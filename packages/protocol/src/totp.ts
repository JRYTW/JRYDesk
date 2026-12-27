import { hmac } from '@noble/hashes/hmac.js';
import { sha1 } from '@noble/hashes/legacy.js';

/** RFC 6238 with what every authenticator app assumes: SHA-1, six digits, thirty seconds. */
export const TOTP_STEP_MS = 30_000;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function toBase32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) out += ALPHABET[(value >> (bits -= 5)) & 31];
  }
  return bits > 0 ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

/** Spaces, dashes and case do not matter. Null when a character does not belong. */
export function fromBase32(text: string): Uint8Array | null {
  const s = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const c of s) {
    const v = ALPHABET.indexOf(c);
    if (v < 0) return null;
    value = ((value << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) out.push((value >> (bits -= 8)) & 255);
  }
  return new Uint8Array(out);
}

export const totpStep = (now: number) => Math.floor(now / TOTP_STEP_MS);

export function totpCode(secret: Uint8Array, step: number): string {
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setBigUint64(0, BigInt(step));
  const h = hmac(sha1, secret, counter);
  const n = new DataView(h.buffer, h.byteOffset).getUint32(h[19]! & 15) & 0x7fffffff;
  return String(n % 1_000_000).padStart(6, '0');
}

/** What the QR code for the authenticator app holds. */
export const totpUri = (secret: Uint8Array, account: string) =>
  `otpauth://totp/${encodeURIComponent(`JRYDesk:${account}`)}?secret=${toBase32(secret)}&issuer=JRYDesk`;
