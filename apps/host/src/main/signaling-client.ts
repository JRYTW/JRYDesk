import WebSocket from 'ws';
import {
  MAX_SESSION_NOTES, MAX_SIGNAL_BYTES, parseFromServer, PROTOCOL_VERSION,
  type FromServer, type HostPlan, type IceServer, type PeerFromHost, type SessionEndReason, type SessionLevel, type SessionNote, type ToServer,
} from '@jrydesk/protocol';

export interface Identity { hostId?: string; hostSecret: string }

const PATIENT_MS = 60_000;

/** What the server is told about this computer besides who it is. */
export type Announcement = Pick<Extract<ToServer, { t: 'host:register' }>, 'pass' | 'presence' | 'wake' | 'app'>;

export interface SignalingEvents {
  /** `plan`: null from a server that knows none. */
  online(hostId: string, plan: HostPlan | null): void;
  /** It changed while online. */
  plan(plan: HostPlan): void;
  offline(): void;
  /** Another copy with this identity took over; nothing happens until retryNow(). */
  replaced(): void;
  sessionNew(sessionId: string, ip: string, iceServers: IceServer[]): void;
  relay(sessionId: string, data: unknown): void;
  sessionEnd(sessionId: string, reason: SessionEndReason): void;
  /** The owner of the server ends a connection, also one that is linked directly, or allows it less. */
  sessionStop?(sessionId: string): void;
  sessionLevel?(sessionId: string, level: SessionLevel): void;
  problem(code: string): void;
  /** Send magic packets for a neighbour. */
  wake(macs: string[]): void;
}

/** The server pings every 20 s; longer silence means the link is dead even if TCP disagrees. */
const SILENCE_MS = 50_000;
const REGISTER_MS = 10_000;
const ANSWER_MS = 5000;
const MAX_BACKOFF_MS = 30_000;
const CLOSE_REPLACED = 4001;

export interface Invitation { code: string; expiresAt: number }

export class SignalingClient {
  private ws: WebSocket | null = null;
  private retry: NodeJS.Timeout | null = null;
  private watchdog: NodeJS.Timeout | null = null;
  private attempts = 0;
  private stopped = false;
  private registered = false;
  private patient = false;
  private watched = false;
  private people: readonly SessionNote[] = [];
  private told = '';
  private asked: ((code: Invitation | null) => void) | null = null;
  private joined: ((ok: boolean) => void) | null = null;

  constructor(
    private readonly url: string,
    private readonly name: string,
    private readonly identity: Identity,
    private readonly events: SignalingEvents,
    /** Of the server, or a join code. Not needed once the server knows this identity. */
    private serverKey: string | null = null,
    private readonly about: () => Announcement = () => ({}),
  ) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  retryNow(): void {
    if (this.stopped || this.registered) return;
    if (this.retry) clearTimeout(this.retry);
    this.attempts = 0;
    this.drop();
    this.connect();
  }

  /** A code with which one more computer can join, or null when the server gives none. */
  invite(): Promise<Invitation | null> {
    if (!this.registered) return Promise.resolve(null);
    this.asked?.(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.asked?.(null), ANSWER_MS);
      this.asked = (code) => {
        clearTimeout(timer);
        this.asked = null;
        resolve(code);
      };
      this.send({ t: 'host:invite' });
    });
  }

  /** Registers with a code from another computer. */
  join(code: string): Promise<boolean> {
    if (this.stopped || this.registered) return Promise.resolve(this.registered);
    this.joined?.(false);
    return new Promise((resolve) => {
      const before = this.serverKey;
      const timer = setTimeout(() => this.joined?.(false), REGISTER_MS);
      this.joined = (ok) => {
        clearTimeout(timer);
        this.joined = null;
        this.serverKey = before;
        resolve(ok);
      };
      this.serverKey = code;
      this.retryNow();
    });
  }

  /** Registers again, because what the server should know has changed. Established links do not notice. */
  refresh(): void {
    if (!this.registered) return;
    this.drop();
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.asked?.(null);
    this.joined?.(false);
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.drop();
  }

  /** Who is connected. The server hears about it only if it asked. */
  report(people: readonly SessionNote[]): void {
    this.people = people.slice(0, MAX_SESSION_NOTES);
    const now = JSON.stringify(this.people);
    if (!this.registered || !this.watched || now === this.told) return;
    this.told = now;
    this.send({ t: 'host:sessions', sessions: [...this.people] });
  }

  relay(sessionId: string, data: PeerFromHost): void {
    this.send({ t: 'relay', sessionId, data });
  }

  endSession(sessionId: string, reason: SessionEndReason): void {
    this.send({ t: 'session:end', sessionId, reason });
  }

  private send(m: ToServer): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private watch(ms: number): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.lost(), ms);
  }

  private connect(): void {
    this.retry = null;
    const ws = new WebSocket(this.url, { maxPayload: MAX_SIGNAL_BYTES * 2, handshakeTimeout: 10_000, perMessageDeflate: false });
    this.ws = ws;
    ws.on('open', () => {
      this.watch(REGISTER_MS);
      this.send({
        t: 'host:register', v: PROTOCOL_VERSION, ...this.identity, name: this.name.slice(0, 64),
        ...(this.serverKey ? { serverKey: this.serverKey } : {}), ...this.about(),
      });
    });
    ws.on('ping', () => this.registered && this.watch(SILENCE_MS));
    ws.on('message', (raw, isBinary) => {
      if (isBinary || ws !== this.ws) return;
      if (this.registered) this.watch(SILENCE_MS);
      const m = parseFromServer(raw.toString());
      if (m) this.dispatch(m);
    });
    ws.on('close', (code) => {
      if (ws !== this.ws) return;
      if (code === CLOSE_REPLACED) {
        this.drop();
        this.events.replaced();
      } else this.lost();
    });
    ws.on('error', () => ws === this.ws && this.lost());
  }

  private dispatch(m: FromServer): void {
    switch (m.t) {
      case 'host:registered':
        this.registered = true;
        this.attempts = 0;
        this.patient = false;
        this.identity.hostId = m.hostId;
        this.watch(SILENCE_MS);
        this.watched = m.watch === true;
        this.told = '';
        this.events.online(m.hostId, m.plan ?? null);
        this.report(this.people);
        this.joined?.(true);
        break;
      case 'host:plan': this.events.plan(m.plan); break;
      case 'session:stop': this.events.sessionStop?.(m.sessionId); break;
      case 'session:level': this.events.sessionLevel?.(m.sessionId, m.level); break;
      case 'host:invited': this.asked?.({ code: m.code, expiresAt: Date.now() + m.expiresInMs }); break;
      case 'session:new': this.events.sessionNew(m.sessionId, m.ip, m.iceServers); break;
      case 'relay': this.events.relay(m.sessionId, m.data); break;
      case 'session:end': this.events.sessionEnd(m.sessionId, m.reason); break;
      case 'error':
        if (this.registered) {
          this.asked?.(null);
          break;
        }
        // Our id belongs to another secret (server data was reset or restored): take a new one.
        if (m.code === 'bad-secret') delete this.identity.hostId;
        // Only a person can fix that; asking often would just use up the server's rate limit.
        this.patient = m.code === 'server-key' || m.code === 'blocked';
        this.events.problem(m.code);
        if (m.code === 'server-key' || m.code === 'blocked' || m.code === 'rate-limited') this.joined?.(false);
        this.lost();
        break;
      case 'host:wake': this.events.wake(m.macs); break;
      case 'client:connected': case 'client:woken': break;
    }
  }

  private drop(): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.removeAllListeners();
      ws.on('error', () => {});
      // close() lets the last frames (session:end) leave; terminate() covers a dead peer.
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1000);
        setTimeout(() => ws.terminate(), 1000).unref();
      } else ws.terminate();
    }
    if (this.registered) {
      this.registered = false;
      this.events.offline();
    }
  }

  private lost(): void {
    this.drop();
    if (this.stopped || this.retry) return;
    const wait = this.patient ? PATIENT_MS : Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(this.attempts++, 10)) * (0.75 + Math.random() * 0.5);
    this.retry = setTimeout(() => this.connect(), wait);
  }
}
