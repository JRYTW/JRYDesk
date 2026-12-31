import type { IceServer } from './signaling.ts';

/** Peer messages travel inside signaling `relay` frames; the server never parses them. */

/** The first five are in every version; the others are new in 3.0 and count as refused when a message lacks them. */
export type PermissionKey = 'input' | 'clipboard' | 'files' | 'audio' | 'system' | 'draw' | 'record' | 'print' | 'privacy' | 'tunnel';
export type Permissions = Record<PermissionKey, boolean>;
export const BASE_PERMISSION_KEYS = ['input', 'clipboard', 'files', 'audio', 'system'] as const satisfies readonly PermissionKey[];
export const PERMISSION_KEYS: readonly PermissionKey[] = [...BASE_PERMISSION_KEYS, 'draw', 'record', 'print', 'privacy', 'tunnel'];

/**
 * What one side can do beyond 2.0. The client lists its own in `hello`, the host in `welcome`; neither sends the
 * other a message of a feature that was not listed. Unknown names are ignored.
 */
export type Feature =
  | 'code' | 'clip' | 'tree' | 'resume' | 'people' | 'draw' | 'record' | 'print' | 'privacy' | 'tunnel' | 'desk' | 'sas' | 'auto' | 'wake' | 'wallpaper'
  | 'lan' | 'presence' | 'limit'
  /** The host is a phone: it takes fingers, and has keys such as Back. */
  | 'touch'
  /** Together with `touch`: it is a television, with the keys of a remote control. */
  | 'tv';
export const FEATURES: readonly Feature[] = [
  'code', 'clip', 'tree', 'resume', 'people', 'draw', 'record', 'print', 'privacy', 'tunnel', 'desk', 'sas', 'auto', 'wake', 'wallpaper', 'lan',
  'presence', 'limit', 'touch', 'tv',
];

export type AuthMethod = 'password' | 'token' | 'prompt';
export type AuthFailReason = 'wrong-credentials' | 'locked' | 'denied' | 'busy' | 'method-disabled' | 'timeout';

export type PeerFromClient =
  | { t: 'hello'; clientNonce: string; clientName: string; deviceId: string; features?: Feature[] }
  /** `mac` is clientProof() for password/token and '' for prompt. */
  | { t: 'auth'; method: AuthMethod; mac: string }
  /** Answer to `auth-code`; `mac` is codeProof(). The code itself never travels. */
  | { t: 'code'; mac: string }
  | { t: 'sdp'; type: 'answer'; sdp: string; mac: string }
  | { t: 'ice'; candidate: IceCandidate | null };

export type PeerFromHost =
  | {
      t: 'challenge';
      hostNonce: string;
      salt: string;
      iterations: number;
      hostName: string;
      methods: AuthMethod[];
    }
  | { t: 'auth-pending' }
  /**
   * The password was right and the host wants the code of the authenticator app too. `mac` is hostProof(): check it
   * before asking the user. Sent again with retry=true after a wrong code.
   */
  | { t: 'auth-code'; mac: string; retry: boolean }
  /** `mac` is hostProof(), or '' for prompt. `iceServers`: with the credentials of the relay, which strangers do not get. */
  | { t: 'auth-ok'; mac: string; permissions: Permissions; iceServers?: IceServer[] }
  /** After wrong-credentials the client may send another `auth` on the same challenge. */
  | { t: 'auth-fail'; reason: AuthFailReason; retryAfterMs?: number }
  | { t: 'sdp'; type: 'offer'; sdp: string; mac: string }
  | { t: 'ice'; candidate: IceCandidate | null };

export interface IceCandidate {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}
