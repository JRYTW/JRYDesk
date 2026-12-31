import type { HostPlan } from './account.ts';

export const PROTOCOL_VERSION = 1;
export const DEFAULT_PORT = 8470;
export const MAX_SIGNAL_BYTES = 256 * 1024;

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

export type SignalErrorCode =
  | 'bad-version'
  | 'bad-message'
  | 'bad-secret'
  | 'host-offline'
  | 'host-busy'
  | 'rate-limited'
  /** Unknown to the server: a computer joins with a code from one that is known, or with the key of the server. */
  | 'server-key'
  /** The owner of the server does not want this computer. Only for a computer that says `app`. */
  | 'blocked'
  /** Nobody on the network of the sleeping computer is online to wake it. */
  | 'no-helper';

export type SessionEndReason =
  | 'client-left'
  | 'host-left'
  | 'closed-by-host'
  | 'auth-failed'
  | 'busy'
  | 'replaced'
  | 'timeout'
  | 'error';

/** Kept by the server while the host sleeps, so that a neighbour can send it a magic packet. */
export interface WakeRecord {
  /** aa:bb:cc:dd:ee:ff, lower case, at most 4. */
  macs: string[];
  /** Same value on every host behind the same router: base64url SHA-256 of the gateway's MAC, prefixed with 'palmdesk net '. */
  net: string;
  /** wakeProof(key); clients that were connected know the key. */
  proof: string;
}

/** What the owner of a server may leave to a connection. It is never more than the computer itself gave. */
export const SESSION_LEVELS = ['full', 'standard', 'view'] as const;
export type SessionLevel = (typeof SESSION_LEVELS)[number];
/** A connection as the computer tells it to a server that asked for it. `lan`: it came directly from the same network, without this server. */
export interface SessionNote { id: string; name: string; since: number; level: SessionLevel; lan?: true }
export const MAX_SESSION_NOTES = 32;

/**
 * Messages a host or client sends to the server. `serverKey`: the key or a join code; only a new computer needs it.
 * `pass`: of this device, '' when it has none any more; without the field the server keeps what it knew. `presence`: presenceProof().
 * `app`: version of the program, from 5.0.1 on. Such a computer understands `session:stop` and `session:level`.
 */
export type ToServer =
  | { t: 'host:register'; v: number; hostId?: string; hostSecret: string; name: string; serverKey?: string; wake?: WakeRecord; pass?: string; presence?: string; app?: string; pulse?: true }
  /** Only after `watch`: everyone who is connected, every time that changes. */
  | { t: 'host:sessions'; sessions: SessionNote[] }
  /** From a registered host: a code that lets one more computer join. */
  | { t: 'host:invite' }
  /** `pass`: of the device that asks. A server where everybody has to sign in lets nobody else through, and says `server-key`. */
  | { t: 'client:wake'; v: number; hostId: string; key: string; pass?: string }
  | { t: 'client:connect'; v: number; hostId: string; pass?: string }
  /** To the way in that a host keeps open on its own network: is it really that host? Before `client:connect`. */
  | { t: 'client:prove'; v: number; hostId: string; nonce: string }
  | { t: 'relay'; sessionId: string; data: unknown }
  | { t: 'session:end'; sessionId: string; reason: SessionEndReason };

/** Messages the server sends. `relay` and `session:end` go both ways. */
export type FromServer =
  | { t: 'host:registered'; hostId: string; iceServers: IceServer[]; plan?: HostPlan; watch?: true; pulse?: true }
  /** A sign of life for those who said `pulse`, because they cannot see the pings. */
  | { t: 'pulse' }
  /** From the owner of the server: end it, also when both sides are linked directly. */
  | { t: 'session:stop'; sessionId: string }
  | { t: 'session:level'; sessionId: string; level: SessionLevel }
  /** The plan of this computer is another one now. */
  | { t: 'host:plan'; plan: HostPlan }
  | { t: 'host:invited'; code: string; expiresInMs: number }
  /** Magic packets are being sent by this many computers. */
  | { t: 'client:woken'; helpers: number }
  /** To a host: send magic packets for these on the local network. */
  | { t: 'host:wake'; macs: string[] }
  /** Answer to `client:prove`: lanProof(). */
  | { t: 'client:proof'; mac: string }
  | { t: 'client:connected'; sessionId: string; iceServers: IceServer[] }
  | { t: 'session:new'; sessionId: string; ip: string; iceServers: IceServer[] }
  | { t: 'relay'; sessionId: string; data: unknown }
  | { t: 'session:end'; sessionId: string; reason: SessionEndReason }
  | { t: 'error'; code: SignalErrorCode; message?: string };

/** 31^8 possibilities, valid once and for minutes, and the server limits attempts. */
export const JOIN_CODE = /^[A-HJ-KM-NP-Z2-9]{8}$/;
/** As people type it: any case, spaces and dashes. Anything else, like the key of a server, stays as it is. */
export function normalizeJoinCode(input: string): string {
  const code = input.replace(/[\s-]/g, '').toUpperCase();
  return JOIN_CODE.test(code) ? code : input.trim();
}
export const formatJoinCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;

export function formatHostId(id: string): string {
  return id.replace(/(\d{3})(?=\d)/g, '$1 ');
}

/** Strips separators. Returns null unless exactly nine digits remain. */
export function normalizeHostId(input: string): string | null {
  const digits = input.replace(/[\s-]/g, '');
  return /^[1-9]\d{8}$/.test(digits) ? digits : null;
}
