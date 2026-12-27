import { createHmac, randomBytes } from 'node:crypto';
import type { IceServer } from '@jrydesk/protocol';

const TURN_TTL_SECONDS = 12 * 3600;
const MAX_URLS = 8; // the protocol validator rejects longer lists

export interface IceOptions {
  stunUrls?: string[];
  turnUrls?: string[];
  turnSecret?: string;
}

/** Time-limited credentials as coturn expects them with `use-auth-secret`. */
export function turnCredentials(secret: string, now = Date.now()): { username: string; credential: string } {
  const username = `${Math.floor(now / 1000) + TURN_TTL_SECONDS}:${randomBytes(6).toString('hex')}`;
  return { username, credential: createHmac('sha1', secret).update(username).digest('base64') };
}

export function iceServerFactory(options: IceOptions, log: (message: string) => void): () => IceServer[] {
  const pick = (urls: string[], scheme: RegExp) => {
    const ok = urls.filter((u) => scheme.test(u) && u.length <= 512).slice(0, MAX_URLS);
    if (ok.length < urls.length) log(`ignored ${urls.length - ok.length} invalid or surplus ICE URL(s)`);
    return ok;
  };
  const stun = pick(options.stunUrls ?? ['stun:stun.l.google.com:19302'], /^stuns?:./);
  let turn = pick(options.turnUrls ?? [], /^turns?:./);
  const secret = options.turnSecret;
  if (turn.length && !secret) {
    log('TURN is disabled: URLs are set but the secret is not');
    turn = [];
  }
  return () => [
    ...(stun.length ? [{ urls: stun }] : []),
    ...(turn.length && secret ? [{ urls: turn, ...turnCredentials(secret) }] : []),
  ];
}
