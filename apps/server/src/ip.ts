import type { IncomingMessage } from 'node:http';
import { isIP, isIPv6 } from 'node:net';

const clean = (ip: string) => ip.trim().replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');

export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    // The last entry is the one our own proxy added; earlier ones can be forged by the caller.
    const last = clean(String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1) ?? '');
    if (isIP(last)) return last;
  }
  return clean(req.socket.remoteAddress ?? '') || 'unknown';
}

/** From a program on this computer, not through a proxy on it. */
export function isLocal(req: IncomingMessage): boolean {
  const from = clean(req.socket.remoteAddress ?? '');
  return req.headers['x-forwarded-for'] === undefined && req.headers.forwarded === undefined
    && (/^127\./.test(from) || from === '::1' || from === clean(req.socket.localAddress ?? '-'));
}

/** One IPv6 subscriber controls a whole /64, so limits apply to the prefix. */
export function limitKey(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const [head = '', tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const fill = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(fill).fill('0'), ...right].slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':');
}

/** The Electron window that controls another computer, also under its name before version 5. No website can have these origins. */
const DESKTOP_ORIGINS = ['jrydesk://app', 'palmdesk://app'];

/** Browsers always send Origin to other sites and with sockets; apps do not. Stops other websites from using a visitor's LAN access. */
export function sameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (origin === undefined || DESKTOP_ORIGINS.includes(origin)) return true;
  try {
    return new URL(origin).host === new URL(`http://${host}`).host || new URL(origin).host === host;
  } catch {
    return false;
  }
}
