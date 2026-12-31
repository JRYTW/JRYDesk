import type { Blocks } from './blocks.ts';
import {
  parsePeerFromClient, PERMISSION_KEYS, randomToken, sdpMac, safeEqual, sessionKey,
  type AuthContext, type AuthFailReason, type AuthMethod, type Feature, type IceCandidate, type IceServer,
  type PeerFromHost, type PermissionKey, type Permissions, type SessionEndReason,
} from '@jrydesk/protocol';
import { t } from '@jrydesk/i18n';
import { NOTHING, type Role } from '../shared/roles.ts';
import { PromptGate, type HostAuth, type Origin } from './auth.ts';
import { comesOverRelay, overTcp, seenOutside, withoutDirect } from './detour.ts';

export const HANDSHAKE_MS = 60_000;
export const PROMPT_MS = 30_000;
/** To find the phone, open the app and type six digits. */
export const CODE_MS = 120_000;
/** From auth-ok until the media link is up. */
export const CONNECT_MS = 30_000;
/** Above the server's own limit of 40 per host, so strangers cannot fill it and make us look busy. */
export const MAX_PENDING = 48;
/** People at the same time. */
export const MAX_SESSIONS = 5;
/** Without this, one connection could keep the host computing proofs for ever. */
export /** What somebody who is blocked hears at most. */
const MAX_WAIT_MS = 3_600_000;
const MAX_SESSION_FAILURES = 5;
const MAX_QUEUED_ICE = 64;

export interface Peer {
  id: string;
  ip: string;
  iceServers: IceServer[];
  deviceId: string;
  name: string;
  /** What the device calls itself and whose it is, once the server has said so; `name` is then made of the person's. */
  device?: string;
  picture?: string;
  origin: Origin;
  /** See HostAuth.trust. */
  epoch: number;
  method: AuthMethod;
  /** Came in with the token of an earlier connection, as a client does by itself when the link broke. */
  resumed?: boolean;
  permissions: Permissions;
  /** Where the permissions come from. `chosen`: the user picked it for this device, instead of the usual one for this way in. */
  role: string;
  chosen: boolean;
  /** What the role gave; the difference is what the user switched during the session. */
  base: Permissions;
  startedAt: number;
  connected: boolean;
  recording: boolean;
  /** A TCP connection of this client goes through this PC. */
  tunneling?: boolean;
  /** It goes through the relay over TCP, see detour.ts. */
  detour?: boolean;
  /** What the client can do beyond 2.0. */
  features: readonly Feature[];
}

/** handoff: another host of this computer goes on. time-limit: the free plan allows no more, but a new connection may start at once.
 *  guest-limit: nobody is signed in, and the time for that is used up for today. */
export type CloseCause = 'closed-by-host' | 'time-limit' | 'guest-limit' | 'host-quit' | 'handoff' | 'replaced' | 'client-left' | 'link-lost' | 'timeout' | 'error';

export interface ManagerDeps {
  auth: HostAuth;
  hostName: string;
  hostId(): string | null;
  /** The usual role for this way in. */
  roleFor(origin: Origin, deviceId: string, epoch: number): Role;
  role(id: string): Role | undefined;
  allowPrompt(): boolean;
  allowMany(): boolean;
  relay(id: string, m: PeerFromHost): void;
  end(id: string, reason: SessionEndReason): void;
  /** Shows the dialog. Resolves to the role that the user gives, or null. `signal` closes it. */
  ask(who: { name: string; ip: string }, signal: AbortSignal): Promise<Role | { blockMs: number } | null>;
  blocks?: Blocks;
  rtc: {
    start(peer: Peer): void;
    answer(id: string, sdp: string): void;
    ice(id: string, c: IceCandidate | null): void;
  };
  /** The direct way does not last for this device where it is now. */
  detour?(deviceId: string, ip: string): boolean;
  opened(peer: Peer): void;
  /** Somebody gave a wrong password or code, or the user said no. */
  refused?(who: { name: string; ip: string }, reason: AuthFailReason): void;
  /** Runs before the signaling session ends; must stop RTC and release input. */
  closed(peer: Peer, cause: CloseCause): void;
  now?(): number;
}

interface Grant { origin: Origin; method: AuthMethod; proof: string; key: Uint8Array | null; epoch: number; resumed?: boolean; role?: Role }

interface Pending {
  id: string;
  ip: string;
  iceServers: IceServer[];
  timer: NodeJS.Timeout;
  /** Set once `hello` was answered. */
  hello: { clientNonce: string; hostNonce: string; deviceId: string; name: string; features: readonly Feature[] } | null;
  prompt: AbortController | null;
  /** The password was right; a code is still to come. */
  code: (Grant & { key: Uint8Array }) | null;
  failures: number;
}

interface Active {
  peer: Peer;
  /** null for prompt sessions, which have no shared secret. */
  key: Uint8Array | null;
  timer: NodeJS.Timeout | null;
  answered: boolean;
  ice: (IceCandidate | null)[];
}

const END_REASON: Record<CloseCause, SessionEndReason> = {
  'closed-by-host': 'closed-by-host', 'time-limit': 'closed-by-host', 'guest-limit': 'closed-by-host', 'host-quit': 'host-left', handoff: 'host-left', replaced: 'replaced',
  'client-left': 'client-left', 'link-lost': 'error', timeout: 'timeout', error: 'error',
};

/** The name comes from a stranger and is shown in a security dialog. */
export function cleanName(raw: string): string {
  const s = raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return s === '' ? t('未命名裝置') : s;
}

/** Handshake and the active sessions (guide 3.2, 3.3). No Electron in here. */
export class SessionManager {
  readonly gate: PromptGate;
  private readonly pending = new Map<string, Pending>();
  /** In the order in which they got in. */
  private readonly active = new Map<string, Active>();
  private readonly now: () => number;

  constructor(private readonly d: ManagerDeps) {
    this.now = d.now ?? Date.now;
    this.gate = new PromptGate(this.now);
  }

  get peers(): Peer[] {
    return [...this.active.values()].map((a) => a.peer);
  }

  /** Nobody is on the way in, so losing the server for a moment would go unnoticed. */
  get quiet(): boolean {
    return this.pending.size === 0 && this.peers.every((p) => p.connected);
  }

  // ----------------------------------------------------------- signaling

  sessionNew(id: string, ip: string, iceServers: IceServer[]): void {
    if (this.pending.has(id) || this.active.has(id)) return;
    if (this.pending.size >= MAX_PENDING) return this.d.end(id, 'busy');
    this.pending.set(id, { id, ip, iceServers, timer: this.deadline(id), hello: null, prompt: null, code: null, failures: 0 });
  }

  sessionEnd(id: string): void {
    this.forget(id);
    // The phone's web socket often dies before the media link does; a live link decides for itself.
    if (this.active.get(id)?.peer.connected === false) this.close(id, 'client-left');
  }

  /** The server forgot every session, but an established peer-to-peer link does not need it. */
  signalingLost(affected: (id: string) => boolean = () => true): void {
    for (const id of [...this.pending.keys()].filter(affected)) this.forget(id);
    for (const p of this.peers) if (!p.connected && affected(p.id)) this.close(p.id, 'error');
  }

  relay(id: string, raw: unknown): void {
    const m = parsePeerFromClient(raw);
    if (!m) return;
    const a = this.active.get(id);
    if (a) {
      if (m.t === 'sdp') this.answer(a, m.sdp, m.mac);
      else if (m.t === 'ice') this.clientIce(a, m.candidate);
      return;
    }
    const p = this.pending.get(id);
    if (!p) return;
    if (m.t === 'hello') {
      if (p.hello) return;
      p.hello = { clientNonce: m.clientNonce, deviceId: m.deviceId, name: cleanName(m.clientName), hostNonce: randomToken(32), features: m.features ?? [] };
      this.d.relay(id, {
        t: 'challenge',
        hostNonce: p.hello.hostNonce,
        salt: this.d.auth.salt,
        iterations: this.d.auth.iterations,
        // Whoever knows or guesses an id gets this far. The name, often that of a person, comes after the login.
        hostName: 'Windows 電腦',
        methods: this.d.allowPrompt() ? ['password', 'token', 'prompt'] : ['password', 'token'],
      });
    } else if (m.t === 'auth') {
      this.authenticate(p, m.method, m.mac);
    } else if (m.t === 'code') {
      this.code(p, m.mac);
    }
  }

  // ------------------------------------------------------ authentication

  private authenticate(p: Pending, method: AuthMethod, mac: string): void {
    const hostId = this.d.hostId();
    if (!p.hello || !hostId || p.prompt) return;
    p.code = null;
    const blocked = this.d.blocks?.left({ deviceId: p.hello.deviceId, name: p.hello.name, ip: p.ip }) ?? 0;
    // How long it really is stays here.
    if (blocked > 0) return this.reject(p, 'denied', Math.min(blocked, MAX_WAIT_MS));
    if (method === 'prompt') {
      void this.prompt(p);
      return;
    }
    const ctx: AuthContext = {
      hostId, method, clientNonce: p.hello.clientNonce, hostNonce: p.hello.hostNonce, deviceId: p.hello.deviceId,
    };
    const r = this.d.auth.check(ctx, mac);
    if (!r.ok) {
      return this.refuse(p, r.reason, r.reason === 'locked' ? r.retryAfterMs : undefined);
    }
    if (this.full(p.hello.deviceId)) return this.reject(p, 'busy');
    const grant = { origin: r.origin, method, proof: r.proof, key: sessionKey(r.key, ctx), epoch: r.epoch, resumed: r.resumed === true };
    if (!r.code) return this.accept(p, grant);
    if (!p.hello.features.includes('code')) return this.refuse(p, 'method-disabled');
    p.code = grant;
    clearTimeout(p.timer);
    p.timer = this.deadline(p.id, CODE_MS);
    this.d.relay(p.id, { t: 'auth-code', mac: r.proof, retry: false });
  }

  private code(p: Pending, mac: string): void {
    const grant = p.code;
    if (!grant) return;
    const r = this.d.auth.checkCode(grant.key, mac, grant.epoch);
    if (r.ok) return this.full(p.hello!.deviceId) ? this.reject(p, 'busy') : this.accept(p, grant);
    if (r.reason === 'locked') return this.reject(p, 'locked', r.retryAfterMs);
    if (++p.failures >= MAX_SESSION_FAILURES) return this.reject(p, r.reason);
    this.tell(p, r.reason);
    this.d.relay(p.id, { t: 'auth-code', mac: grant.proof, retry: true });
  }

  private async prompt(p: Pending): Promise<void> {
    const hello = p.hello!;
    if (!this.d.allowPrompt()) return this.refuse(p, 'method-disabled');
    if (this.full(hello.deviceId)) return this.reject(p, 'busy');
    const blocked = this.gate.blocked();
    if (blocked) return this.reject(p, blocked.reason, blocked.reason === 'denied' ? blocked.retryAfterMs : undefined);

    this.gate.open();
    clearTimeout(p.timer);
    const abort = (p.prompt = new AbortController());
    this.d.relay(p.id, { t: 'auth-pending' });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, PROMPT_MS);
    const answer = await this.d.ask({ name: hello.name, ip: p.ip }, abort.signal).catch(() => null);
    clearTimeout(timer);
    p.prompt = null;
    const role = answer && 'blockMs' in answer ? null : answer;
    if (answer && 'blockMs' in answer) this.d.blocks?.add({ deviceId: hello.deviceId, name: hello.name, ip: p.ip }, answer.blockMs);
    if (!this.pending.has(p.id)) return this.gate.close('cancelled');
    if (!role || abort.signal.aborted) {
      this.gate.close('denied');
      return this.reject(p, timedOut ? 'timeout' : 'denied');
    }
    this.gate.close('accepted');
    if (this.full(hello.deviceId)) return this.reject(p, 'busy');
    this.accept(p, { origin: 'prompt', method: 'prompt', proof: '', key: null, epoch: -1, role });
  }

  /** The same device takes the place of its own session, so that one does not count. */
  private full(deviceId: string): boolean {
    const others = this.peers.filter((p) => p.deviceId !== deviceId).length;
    return others >= (this.d.allowMany() ? MAX_SESSIONS : 1);
  }

  /** The phone may try again in this session, a few times. */
  private refuse(p: Pending, reason: AuthFailReason, retryAfterMs?: number): void {
    if (++p.failures >= MAX_SESSION_FAILURES) return this.reject(p, reason, retryAfterMs);
    this.tell(p, reason);
    this.d.relay(p.id, { t: 'auth-fail', reason, ...(retryAfterMs ? { retryAfterMs } : {}) });
  }

  private tell(p: Pending, reason: AuthFailReason): void {
    if (p.hello && (reason === 'wrong-credentials' || reason === 'locked' || reason === 'denied')) this.d.refused?.({ name: p.hello.name, ip: p.ip }, reason);
  }

  /** Answers and ends the session. */
  private reject(p: Pending, reason: AuthFailReason, retryAfterMs?: number): void {
    this.tell(p, reason);
    this.d.relay(p.id, { t: 'auth-fail', reason, ...(retryAfterMs ? { retryAfterMs } : {}) });
    this.forget(p.id);
    this.d.end(p.id, reason === 'busy' || reason === 'timeout' ? reason : 'auth-failed');
  }

  private deadline(id: string, ms = HANDSHAKE_MS): NodeJS.Timeout {
    return setTimeout(() => {
      const p = this.pending.get(id);
      if (p) this.reject(p, 'timeout');
    }, ms);
  }

  private forget(id: string): void {
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.prompt?.abort();
  }

  private accept(p: Pending, grant: Grant): void {
    const hello = p.hello!;
    this.forget(p.id);
    this.closeDevice(hello.deviceId, 'replaced');
    const peer: Peer = {
      id: p.id, ip: p.ip, iceServers: p.iceServers, deviceId: hello.deviceId, name: hello.name,
      origin: grant.origin, epoch: grant.epoch, method: grant.method, resumed: grant.resumed === true, startedAt: this.now(), connected: false, recording: false, features: hello.features,
      ...this.rights(hello.deviceId, grant),
    };
    const relay = overTcp(p.iceServers);
    peer.detour = this.d.detour?.(hello.deviceId, p.ip) === true && relay.length > 0;
    const iceServers = peer.detour ? relay : p.iceServers;
    this.active.set(p.id, { peer, key: grant.key, answered: false, ice: [], timer: setTimeout(() => this.close(p.id, 'timeout'), CONNECT_MS) });
    this.d.relay(p.id, { t: 'auth-ok', mac: grant.proof, permissions: { ...peer.permissions }, ...(iceServers.length > 0 ? { iceServers } : {}) });
    this.d.opened(peer);
    this.d.rtc.start(peer);
  }

  /** What the user just decided in the dialog; else the role for this way in, with what was switched before the device left. */
  private rights(deviceId: string, { origin, role, epoch }: Grant): Pick<Peer, 'role' | 'chosen' | 'base' | 'permissions'> {
    const give = (r: Role, chosen: boolean, change: (k: PermissionKey, on: boolean) => boolean = (_k, on) => on) => ({
      role: r.id, chosen, base: { ...r.permissions },
      permissions: Object.fromEntries(PERMISSION_KEYS.map((k) => [k, change(k, r.permissions[k])])) as Permissions,
    });
    if (role) return give(role, true);
    const usual = this.d.roleFor(origin, deviceId, epoch);
    const left = this.d.auth.parkedRights(deviceId);
    if (!left) return origin === 'prompt' ? give({ id: usual.id, name: '', permissions: NOTHING }, false) : give(usual, false);
    const { permissions: had, base } = left;
    const same = left.origin === origin && left.by === this.d.auth.secretAt(epoch);
    // From another host of this computer, which knows no roles.
    if (!base) return give(usual, false, (k, on) => (same ? had[k] : on && had[k]));
    // Another way in is no way around what was switched off for this device.
    if (!same) return give(usual, false, (k, on) => on && (had[k] || (!left.chosen && !base[k])));
    const picked = left.chosen ? this.d.role(left.role) : undefined;
    const now = picked ?? usual;
    return give(now, picked !== undefined, (k, on) => (had[k] === base[k] ? on : had[k] ? on || now.id === left.role : false));
  }

  // -------------------------------------------------------------- WebRTC

  localOffer(id: string, sdp: string): void {
    const a = this.active.get(id);
    if (a) this.d.relay(id, { t: 'sdp', type: 'offer', sdp, mac: a.key ? sdpMac(a.key, 'offer', sdp) : '' });
  }

  localIce(id: string, candidate: IceCandidate | null): void {
    const a = this.active.get(id);
    if (a && (!a.peer.detour || seenOutside(candidate))) this.d.relay(id, { t: 'ice', candidate });
  }

  private answer(a: Active, sdp: string, mac: string): void {
    if (a.answered) return;
    // A wrong MAC means someone between the two ends changed the DTLS fingerprint.
    if (!safeEqual(a.key ? sdpMac(a.key, 'answer', sdp) : '', mac)) return this.close(a.peer.id, 'error');
    a.answered = true;
    this.d.rtc.answer(a.peer.id, a.peer.detour ? withoutDirect(sdp) : sdp);
    for (const c of a.ice.splice(0)) this.d.rtc.ice(a.peer.id, c);
  }

  private clientIce(a: Active, c: IceCandidate | null): void {
    if (a.peer.detour && !comesOverRelay(c)) return;
    if (a.answered) this.d.rtc.ice(a.peer.id, c);
    else if (a.ice.length < MAX_QUEUED_ICE) a.ice.push(c);
  }

  linkUp(id: string): void {
    const a = this.active.get(id);
    if (!a) return;
    if (a.timer) clearTimeout(a.timer);
    a.timer = null;
    a.peer.connected = true;
  }

  close(id: string, cause: CloseCause): void {
    const a = this.active.get(id);
    if (!a) return;
    this.active.delete(id);
    if (a.timer) clearTimeout(a.timer);
    const { peer } = a;
    const { auth } = this.d;
    if (cause === 'closed-by-host') {
      auth.dropResume(peer.deviceId);
      // Extra rights were for that session, which the user has just ended; restrictions stay.
      const usual = this.d.roleFor(peer.origin, peer.deviceId, peer.epoch);
      const gave = peer.chosen ? usual.permissions : peer.base;
      auth.parkRights(peer.deviceId, {
        origin: peer.origin, by: auth.secretAt(peer.epoch), role: usual.id, chosen: false, base: { ...usual.permissions },
        permissions: Object.fromEntries(PERMISSION_KEYS.map((k) => [k, usual.permissions[k] && (peer.permissions[k] || !gave[k])])) as Permissions,
      });
    } else {
      auth.parkResume(peer.deviceId);
      const { origin, role, chosen, base, permissions } = peer;
      auth.parkRights(peer.deviceId, { origin, by: auth.secretAt(peer.epoch), role, chosen, base, permissions });
    }
    // Whoever was connected could read the password on the screen, however they got in. One that
    // never led to a working session stays valid, so the user can simply retry.
    if (peer.connected) void auth.rotateOneTime();
    this.d.closed(peer, cause);
    this.d.end(peer.id, END_REASON[cause]);
  }

  closeAll(cause: CloseCause): void {
    for (const p of this.peers) this.close(p.id, cause);
  }

  private closeDevice(deviceId: string, cause: CloseCause): void {
    for (const p of this.peers) if (p.deviceId === deviceId) this.close(p.id, cause);
  }

  /** Ends the device's session too, or it could ask to be trusted again. */
  revoke(deviceId: string): void {
    this.d.auth.revoke(deviceId);
    this.closeDevice(deviceId, 'closed-by-host');
  }

  shutdown(cause: 'host-quit' | 'handoff' = 'host-quit'): void {
    for (const id of [...this.pending.keys()]) {
      this.forget(id);
      this.d.end(id, 'host-left');
    }
    this.closeAll(cause);
  }
}
