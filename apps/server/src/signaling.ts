import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { RawData } from 'ws';
import {
  PROTOCOL_VERSION,
  lanProof,
  normalizeJoinCode,
  parseToServer,
  safeEqual,
  type FromServer,
  type IceServer,
  type HostPlan,
  type Plan,
  type SessionEndReason,
  type SessionLevel,
  type SessionNote,
  type SignalErrorCode,
  type ToServer,
  wakeProof,
} from '@jrydesk/protocol';
import { limitKey } from './ip.ts';
import type { Link } from './line.ts';
import { RateLimiter, TokenBucket } from './limits.ts';
import type { HostRegistry } from './registry.ts';

const HEARTBEAT_MS = 20_000;
const MAX_MISSED_PINGS = 2;
/** How long a socket may stay open without being a registered host or in a session. */
const IDLE_MS = 10_000;
const MAX_IDLE_PER_IP = 30;
const MAX_SESSIONS_PER_HOST = 40;
/** A household with several devices shares one address. */
const MAX_SESSIONS_PER_HOST_AND_IP = 4;
const MAX_RELAY_BACKLOG = 1024 * 1024;
/** More neighbours than this do not make a computer wake up any better. */
const MAX_WAKE_HELPERS = 4;
const INVITE_MS = 10 * 60_000;
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export const CLOSE = { idle: 4000, replaced: 4001, abuse: 1008, shutdown: 1001 } as const;

interface Session {
  id: string;
  host: Peer;
  client: Peer;
  frames: TokenBucket;
  bytes: TokenBucket;
}

/** Lets new computers in that know no key of the server. */
export interface Joins { use(key: string): boolean }
/** Knows what a computer may do. */
export interface Plans {
  /** The owner of the server has turned it away. */
  isBlocked(hostId: string): boolean;
  hostPlan(hostId: string): HostPlan;
  /** Nobody without an account or licence may use the server, whatever else they have. */
  readonly closed: boolean;
  admits(pass: string | undefined): boolean;
  /** For a computer that is known and says nothing about its pass. */
  admitsHost(hostId: string): boolean;
  link(hostId: string, pass: string): void;
}

interface Peer {
  ws: Link;
  ip: string;
  role?: 'host' | 'client';
  /** Set once a host is registered. */
  hostId?: string;
  /** presenceProof() of a host, kept only while it is online. */
  presence?: string;
  /** What a host was told last. */
  plan?: HostPlan;
  /** The version of a host that can be told to end a connection. */
  app?: string;
  /** It cannot see a ping, so it gets a message with it. */
  pulse?: boolean;
  /** Its connections as it says itself: also those that no longer need the server. */
  notes?: SessionNote[];
  sessions: Map<string, Session>;
  since?: number;
  /** Budget for frames that lead nowhere: invalid, or for a session that is gone. */
  waste: TokenBucket;
  missedPings: number;
  idle?: NodeJS.Timeout;
}

const digest = (text: string) => createHash('sha256').update(text).digest();

export class SignalingHub {
  private readonly peers = new Set<Peer>();
  private readonly hosts = new Map<string, Peer>();
  private readonly idlePerIp = new Map<string, number>();
  private readonly connectLimit = new RateLimiter(20);
  private readonly registerLimit = new RateLimiter(30);
  private readonly wakeLimit = new RateLimiter(10);
  private readonly wakeHostLimit = new RateLimiter(4);
  private readonly inviteLimit = new RateLimiter(6);
  /** By the host that asked: its newest code replaces the one before. */
  private readonly invites = new Map<string, { digest: Buffer; until: number }>();
  private timer: NodeJS.Timeout | undefined;
  private readonly keyDigest: Buffer | undefined;
  /** Since the start. */
  private connections = 0;
  private refused = 0;

  constructor(
    private readonly registry: HostRegistry,
    private readonly iceServers: () => IceServer[],
    private readonly log: (message: string) => void,
    serverKey?: string,
    private readonly lanKey?: string,
    private readonly tickets?: Joins,
    private readonly accounts?: Plans,
  ) {
    this.keyDigest = serverKey ? digest(serverKey) : undefined;
  }

  start(): void {
    this.timer = setInterval(() => this.heartbeat(), HEARTBEAT_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    for (const peer of this.peers) peer.ws.close(CLOSE.shutdown, 'server shutting down');
  }

  admits(ip: string): boolean {
    return (this.idlePerIp.get(limitKey(ip)) ?? 0) < MAX_IDLE_PER_IP;
  }

  get online(): number {
    return this.hosts.size;
  }

  get counters(): { online: number; sessions: number; connections: number; refused: number } {
    let sessions = 0;
    for (const { sessions: own, notes } of this.hosts.values()) sessions += notes?.length ?? own.size;
    return { online: this.hosts.size, sessions, connections: this.connections, refused: this.refused };
  }

  /** The computers that are online. */
  list(): { hostId: string; since: number; sessions: number; app: string; people: SessionNote[] }[] {
    return [...this.hosts].map(([hostId, { since = 0, sessions, app = '', notes }]) => ({ hostId, since, sessions: notes?.length ?? sessions.size, app, people: notes ?? [] }));
  }

  /** Ends one connection of a computer, or all. Both sides may be linked directly, so the computer has to do it. False: it cannot. */
  stopSessions(hostId: string, only?: string): boolean {
    const host = this.hosts.get(hostId);
    if (!host?.app) return false;
    const ids = new Set([...(host.notes ?? []).map((n) => n.id), ...host.sessions.keys()]);
    for (const id of ids) if (only === undefined || id === only) this.send(host, { t: 'session:stop', sessionId: id });
    return only === undefined || ids.has(only);
  }

  setLevel(hostId: string, sessionId: string, level: SessionLevel): boolean {
    const host = this.hosts.get(hostId);
    if (!host?.app || !host.notes?.some((n) => n.id === sessionId)) return false;
    this.send(host, { t: 'session:level', sessionId, level });
    return true;
  }

  /** After its id was blocked: it hears why when it comes back. */
  turnAway(hostId: string): void {
    const host = this.hosts.get(hostId);
    if (!host) return;
    this.stopSessions(hostId);
    host.ws.close(CLOSE.idle, 'blocked');
    this.remove(host);
  }

  isOnline(hostId: string): boolean {
    return this.hosts.has(hostId);
  }

  isPresent(hostId: string, proof: string): boolean {
    const presence = this.hosts.get(hostId)?.presence;
    return presence !== undefined && safeEqual(presence, proof);
  }

  /** Tells every computer whose plan is not what it was told. */
  sendPlans(): void {
    if (!this.accounts) return;
    for (const [id, peer] of this.hosts) {
      // It comes back, and then hears why it may not.
      if (this.accounts.closed && !this.accounts.admitsHost(id)) {
        peer.ws.close(CLOSE.idle, 'sign in');
        this.remove(peer);
        continue;
      }
      const plan = this.accounts.hostPlan(id);
      if (plan.plan === peer.plan?.plan && plan.signedIn === peer.plan.signedIn) continue;
      peer.plan = plan;
      this.send(peer, { t: 'host:plan', plan });
    }
  }

  add(ws: Link, ip: string): void {
    const peer: Peer = { ws, ip, sessions: new Map(), waste: new TokenBucket(100, 5), missedPings: 0 };
    this.peers.add(peer);
    this.setIdle(peer, true);
    ws.on('pong', () => (peer.missedPings = 0));
    ws.on('error', () => {}); // ws closes the socket itself, with the matching code
    ws.on('close', () => this.remove(peer));
    ws.on('message', (data, isBinary) => {
      peer.missedPings = 0; // a pong can be stuck behind a relay backlog
      // Relayed data is arbitrary JSON; nesting deep enough makes JSON.stringify throw.
      try {
        this.receive(peer, data, isBinary);
      } catch {
        this.reject(peer);
      }
    });
  }

  private receive(peer: Peer, data: RawData, isBinary: boolean): void {
    if (peer.ws.readyState !== peer.ws.OPEN) return;
    const msg = isBinary ? null : parseToServer(data.toString());
    switch (msg?.t) {
      case 'host:register':
        return this.register(peer, msg);
      case 'host:invite':
        return this.invite(peer);
      case 'host:sessions':
        if (!peer.hostId || !this.accounts) return this.reject(peer);
        peer.notes = msg.sessions;
        return;
      case 'client:connect':
        return this.connect(peer, msg);
      case 'client:prove':
        return this.prove(peer, msg);
      case 'client:wake':
        return this.wake(peer, msg);
      case 'relay': {
        const s = peer.sessions.get(msg.sessionId);
        if (!s) return this.stale(peer);
        const target = s.host === peer ? s.client : s.host;
        const allowed = s.frames.take() && s.bytes.take((data as Buffer).length) && target.ws.bufferedAmount <= MAX_RELAY_BACKLOG;
        return allowed ? this.send(target, msg) : this.end(s, 'error');
      }
      case 'session:end': {
        const s = peer.sessions.get(msg.sessionId);
        return s ? this.end(s, msg.reason, peer) : this.stale(peer);
      }
      default:
        this.reject(peer);
    }
  }

  private register(peer: Peer, msg: Extract<ToServer, { t: 'host:register' }>): void {
    if (peer.role === 'client' || peer.hostId) return this.reject(peer);
    peer.role = 'host';
    if (!this.registerLimit.allow(limitKey(peer.ip))) return this.error(peer, 'rate-limited');
    if (msg.v !== PROTOCOL_VERSION) return this.error(peer, 'bad-version');
    // Before claim(), which would hand out an id. A known host has a secret of its own and needs nothing that others know, too.
    const known = this.registry.owns(msg.hostId, msg.hostSecret);
    const { accounts } = this;
    if (known && accounts?.isBlocked(msg.hostId!)) {
      this.refused++;
      return this.error(peer, msg.app ? 'blocked' : 'server-key');
    }
    const own = known && msg.pass === undefined ? accounts?.admitsHost(msg.hostId!) : accounts?.admits(msg.pass);
    if (!own && (accounts?.closed || (this.keyDigest && !known && !this.mayJoin(msg.serverKey ?? '')))) {
      this.refused++;
      return this.error(peer, 'server-key');
    }
    const id = this.registry.claim(msg.hostId, msg.hostSecret, (h) => this.hosts.has(h), msg.wake);
    if (!id) return this.error(peer, 'bad-secret');

    const previous = this.hosts.get(id);
    this.hosts.set(id, peer);
    peer.hostId = id;
    peer.presence = msg.presence;
    peer.since = Date.now();
    if (msg.app) peer.app = msg.app;
    if (msg.pulse) peer.pulse = true;
    // An id that was forgotten and given out again must not bring the plan of its former computer.
    const pass = msg.pass ?? (known ? undefined : '');
    if (pass !== undefined) this.accounts?.link(id, pass);
    const plan = this.accounts?.hostPlan(id);
    if (plan) peer.plan = plan;
    else delete peer.plan;
    this.setIdle(peer, false);
    if (previous) {
      this.endAll(previous, 'host-left');
      previous.ws.close(CLOSE.replaced, 'replaced');
    }
    this.send(peer, { t: 'host:registered', hostId: id, iceServers: this.iceServers(), ...(plan ? { plan } : {}), ...(accounts && msg.app ? { watch: true } : {}), ...(msg.pulse ? { pulse: true } : {}) });
    this.log(`host ${id} online`);
  }

  private mayJoin(key: string): boolean {
    if (timingSafeEqual(this.keyDigest!, digest(key))) return true;
    const typed = digest(normalizeJoinCode(key));
    for (const [id, { digest: code, until }] of this.invites) {
      if (until < Date.now() || !timingSafeEqual(code, typed)) continue;
      this.invites.delete(id);
      this.log(`a computer joined with a code from ${id}`);
      return true;
    }
    return this.tickets?.use(key) ?? false;
  }

  private invite(peer: Peer): void {
    if (!peer.hostId) return this.reject(peer);
    if (!this.inviteLimit.allow(peer.hostId)) return this.error(peer, 'rate-limited');
    const code = Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
    this.invites.set(peer.hostId, { digest: digest(code), until: Date.now() + INVITE_MS });
    this.send(peer, { t: 'host:invited', code, expiresInMs: INVITE_MS });
  }

  /** Only for the way in that a host keeps open on its own network. */
  private prove(peer: Peer, msg: Extract<ToServer, { t: 'client:prove' }>): void {
    if (peer.role || this.lanKey === undefined) return this.reject(peer);
    peer.role = 'client';
    if (msg.v !== PROTOCOL_VERSION) return this.error(peer, 'bad-version');
    if (!this.hosts.has(msg.hostId)) return this.error(peer, 'host-offline');
    this.send(peer, { t: 'client:proof', mac: lanProof(this.lanKey, msg.hostId, msg.nonce) });
  }

  /** Whoever wants to a computer has to be somebody, too, however they came by its password. */
  private lets(pass: string | undefined): boolean {
    if (!this.accounts?.closed || this.accounts.admits(pass)) return true;
    this.refused++;
    return false;
  }

  private connect(peer: Peer, msg: Extract<ToServer, { t: 'client:connect' }>): void {
    if (peer.role === 'host' || peer.sessions.size) return this.reject(peer);
    peer.role = 'client';
    if (!this.connectLimit.allow(limitKey(peer.ip))) return this.error(peer, 'rate-limited');
    if (msg.v !== PROTOCOL_VERSION) return this.error(peer, 'bad-version');
    if (!this.lets(msg.pass)) return this.error(peer, 'server-key');
    const host = this.hosts.get(msg.hostId);
    if (!host) return this.error(peer, 'host-offline');
    const sameIp = [...host.sessions.values()].filter((s) => limitKey(s.client.ip) === limitKey(peer.ip));
    // Both ends keep an established WebRTC link on 'timeout'; 'replaced' would let a stranger on the same NAT cut it.
    if (sameIp.length >= MAX_SESSIONS_PER_HOST_AND_IP) this.end(sameIp[0]!, 'timeout');
    if (host.sessions.size >= MAX_SESSIONS_PER_HOST) return this.error(peer, 'host-busy');

    const session: Session = {
      id: randomBytes(16).toString('base64url'),
      host,
      client: peer,
      frames: new TokenBucket(300, 50),
      bytes: new TokenBucket(512 * 1024, 32 * 1024),
    };
    host.sessions.set(session.id, session);
    peer.sessions.set(session.id, session);
    this.connections++;
    this.setIdle(peer, false);
    // The host hears first, so it knows the session before anything can be relayed on it.
    this.send(host, { t: 'session:new', sessionId: session.id, ip: peer.ip, iceServers: this.iceServers() });
    // Anyone can get this far. Whoever logs in gets the relay from the host, in `auth-ok`.
    this.send(peer, { t: 'client:connected', sessionId: session.id, iceServers: this.iceServers().filter((s) => s.credential === undefined) });
  }

  /** Asks computers on the same network to wake a sleeping one. Whoever was connected to it knows its key. */
  private wake(peer: Peer, msg: Extract<ToServer, { t: 'client:wake' }>): void {
    if (peer.role === 'host' || peer.sessions.size) return this.reject(peer);
    peer.role = 'client';
    if (!this.wakeLimit.allow(limitKey(peer.ip))) return this.error(peer, 'rate-limited');
    if (msg.v !== PROTOCOL_VERSION) return this.error(peer, 'bad-version');
    if (!this.lets(msg.pass)) return this.error(peer, 'server-key');
    const record = this.registry.wakeRecord(msg.hostId);
    // The same answer whether the computer, its record or the key is wrong.
    if (!record || !timingSafeEqual(digest(record.proof), digest(wakeProof(msg.key)))) return this.error(peer, 'no-helper');
    // Only now, or a stranger could use up the attempts of the owner.
    if (!this.wakeHostLimit.allow(msg.hostId)) return this.error(peer, 'rate-limited');
    const helpers = [...this.hosts].filter(([id]) => id !== msg.hostId && this.registry.wakeRecord(id)?.net === record.net).slice(0, MAX_WAKE_HELPERS);
    if (helpers.length === 0) return this.error(peer, 'no-helper');
    for (const [, helper] of helpers) this.send(helper, { t: 'host:wake', macs: record.macs });
    this.send(peer, { t: 'client:woken', helpers: helpers.length });
  }

  /** Tells everyone in the session except `by`, who already knows. */
  private end(s: Session, reason: SessionEndReason, by?: Peer): void {
    for (const peer of [s.host, s.client]) {
      peer.sessions.delete(s.id);
      if (peer !== by) this.send(peer, { t: 'session:end', sessionId: s.id, reason });
    }
    if (this.peers.has(s.client)) this.setIdle(s.client, true);
  }

  private endAll(peer: Peer, reason: SessionEndReason): void {
    for (const s of [...peer.sessions.values()]) this.end(s, reason, peer);
  }

  private remove(peer: Peer): void {
    this.peers.delete(peer);
    this.setIdle(peer, false);
    this.endAll(peer, peer.role === 'host' ? 'host-left' : 'client-left');
    if (peer.hostId && this.hosts.get(peer.hostId) === peer) {
      this.hosts.delete(peer.hostId);
      this.registry.touch(peer.hostId);
      this.log(`host ${peer.hostId} offline`);
    }
  }

  private setIdle(peer: Peer, idle: boolean): void {
    if (idle === (peer.idle !== undefined)) return;
    const key = limitKey(peer.ip);
    const count = (this.idlePerIp.get(key) ?? 0) + (idle ? 1 : -1);
    if (count > 0) this.idlePerIp.set(key, count);
    else this.idlePerIp.delete(key);
    clearTimeout(peer.idle);
    peer.idle = idle ? setTimeout(() => peer.ws.close(CLOSE.idle, 'idle'), IDLE_MS) : undefined;
  }

  private heartbeat(): void {
    for (const peer of this.peers) {
      if (peer.missedPings >= MAX_MISSED_PINGS) {
        peer.ws.terminate();
        continue;
      }
      peer.missedPings++;
      if (peer.ws.readyState === peer.ws.OPEN) peer.ws.ping();
      if (peer.pulse) this.send(peer, { t: 'pulse' });
    }
    // Plans run out by themselves, too.
    this.sendPlans();
    this.connectLimit.sweep();
    this.registerLimit.sweep();
    this.wakeLimit.sweep();
    this.wakeHostLimit.sweep();
    this.inviteLimit.sweep();
    for (const [id, { until }] of this.invites) if (until < Date.now()) this.invites.delete(id);
  }

  private send(peer: Peer, msg: FromServer): void {
    if (peer.ws.readyState === peer.ws.OPEN) peer.ws.send(JSON.stringify(msg));
  }

  private error(peer: Peer, code: SignalErrorCode): void {
    this.send(peer, { t: 'error', code });
    this.waste(peer);
  }

  private reject(peer: Peer): void {
    this.error(peer, 'bad-message');
  }

  /** A frame for a session that is gone. Clients decide when sessions end, so hosts must not pay for it. */
  private stale(peer: Peer): void {
    if (peer.role !== 'host') this.waste(peer);
  }

  private waste(peer: Peer): void {
    if (!peer.waste.take()) peer.ws.close(CLOSE.abuse, 'too many invalid messages');
  }
}
