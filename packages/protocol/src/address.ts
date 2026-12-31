import { DEFAULT_PORT, formatHostId, normalizeHostId } from './signaling.ts';

/** Where a computer is found: its id, and the server that knows it. */
export interface DeskAddress {
  hostId: string;
  /** Origin such as https://desk.example.com; null means the server the app itself uses. */
  server: string | null;
  password?: string;
}

const PRIVATE_HOST =
  /^(localhost|.*\.local|127(\.\d+){3}|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|169\.254(\.\d+){2}|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])(\.\d+){2}|[^.:]+)$/i;

/** Plain http is only acceptable where no stranger can listen. */
export const isPrivateHost = (host: string): boolean => PRIVATE_HOST.test(host);

/** Accepts what people type or paste. Returns an origin, or null. */
export function normalizeServer(input: string): string | null {
  const text = input.trim();
  if (!text || text.length > 300 || /\s/.test(text)) return null;
  const typed = /^https?:\/\//i.test(text);
  try {
    let u = new URL(typed ? text : `https://${text}`);
    if (u.username || u.password || !u.hostname) return null;
    if (!typed && isPrivateHost(u.hostname)) {
      u = new URL(`http://${text}`);
      if (!u.port && !/:80(\/|$)/.test(text)) u.port = String(DEFAULT_PORT);
    }
    if (u.protocol === 'http:' && !isPrivateHost(u.hostname)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** `482 915 037`, `482915037@desk.example.com`, or the whole link from the QR code. */
export function parseDeskAddress(input: string): DeskAddress | null {
  const text = input.trim();
  if (text.length > 1024) return null;
  if (/^https?:\/\//i.test(text)) {
    const hash = text.indexOf('#');
    const server = normalizeServer(hash < 0 ? text : text.slice(0, hash));
    const q = new URLSearchParams(hash < 0 ? '' : text.slice(hash + 1));
    const hostId = normalizeHostId(q.get('id') ?? '');
    const password = q.get('pw');
    return server && hostId ? { hostId, server, ...(password ? { password } : {}) } : null;
  }
  const at = text.indexOf('@');
  const hostId = normalizeHostId(at < 0 ? text : text.slice(0, at));
  if (!hostId) return null;
  if (at < 0) return { hostId, server: null };
  const server = normalizeServer(text.slice(at + 1));
  return server ? { hostId, server } : null;
}

export function formatDeskAddress(a: { hostId: string; server: string | null }): string {
  return a.server ? `${formatHostId(a.hostId)} @ ${a.server.replace(/^https?:\/\//, '')}` : formatHostId(a.hostId);
}

export const socketUrl = (server: string): string => `${server.replace(/^http/, 'ws')}/ws`;
