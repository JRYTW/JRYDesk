import { hmac } from '@noble/hashes/hmac.js';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { AuthMethod } from './peer.ts';

/** High enough to slow guessing, low enough for pure-JS on an iPhone over plain http. */
export const PBKDF2_ITERATIONS = 100_000;

const te = new TextEncoder();

export function toBase64Url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('invalid base64url');
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** getRandomValues is available on insecure origins, unlike crypto.subtle. */
export function randomToken(bytes = 32): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** Derives K from a password. Uses WebCrypto when the page is a secure context. */
export async function deriveKey(password: string, salt: string, iterations: number): Promise<Uint8Array> {
  const pw = te.encode(password.normalize('NFKC'));
  const saltBytes = fromBase64Url(salt);
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const key = await subtle.importKey('raw', pw as BufferSource, 'PBKDF2', false, ['deriveBits']);
    const bits = await subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes as BufferSource, iterations },
      key,
      256,
    );
    return new Uint8Array(bits);
  }
  return pbkdf2Async(sha256, pw, saltBytes, { c: iterations, dkLen: 32 });
}

export interface AuthContext {
  hostId: string;
  method: AuthMethod;
  clientNonce: string;
  hostNonce: string;
  deviceId: string;
}

function mac(key: Uint8Array, parts: string[]): string {
  return toBase64Url(hmac(sha256, key, te.encode(JSON.stringify(parts))));
}

const transcript = (c: AuthContext) => [c.hostId, c.method, c.clientNonce, c.hostNonce, c.deviceId];

export const clientProof = (key: Uint8Array, c: AuthContext) => mac(key, ['palmdesk/1 client', ...transcript(c)]);
export const hostProof = (key: Uint8Array, c: AuthContext) => mac(key, ['palmdesk/1 host', ...transcript(c)]);

export function sessionKey(key: Uint8Array, c: AuthContext): Uint8Array {
  return fromBase64Url(mac(key, ['palmdesk/1 session', ...transcript(c)]));
}

/** Binds the SDP, and so the DTLS fingerprint, to the authenticated session. */
export const sdpMac = (session: Uint8Array, type: 'offer' | 'answer', sdp: string) =>
  mac(session, ['palmdesk/1 sdp', type, sdp]);

/** Digits of an authenticator app, or a recovery code; spaces, dashes and case do not matter. */
export const normalizeCode = (code: string) => code.normalize('NFKC').replace(/[\s-]/g, '').toUpperCase();
export const codeProof = (session: Uint8Array, code: string) => mac(session, ['palmdesk/1 code', normalizeCode(code)]);

/** What the server keeps to check a wake key without knowing it. */
export const wakeProof = (key: string) => toBase64Url(sha256(te.encode(`palmdesk/1 wake ${key}`)));

export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Shows a client that this is the host it knows, before it says anything: many networks use the same addresses. */
export const lanProof = (key: string, hostId: string, nonce: string) => mac(fromBase64Url(key), ['palmdesk/1 lan', hostId, nonce]);
