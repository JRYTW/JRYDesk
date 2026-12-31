import WebSocket from 'ws';
import {
  MAX_SESSION_NOTES, MAX_SIGNAL_BYTES, parseFromServer, PROTOCOL_VERSION,
  type FromServer, type HostPlan, type IceServer, type PeerFromHost, type SessionEndReason, type SessionLevel, type SessionNote, type Socket, type ToServer,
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
  /** One more try led to nothing. */
  unreachable?(): void;
}

export type Dial = () => Socket;

/** Straight to the server. This one can see the pings. */
export function direct(url: string): Socket {
  const ws = new WebSocket(url, { maxPayload: MAX_SIGNAL_BYTES * 2, handshakeTimeout: 10_000, perMessageDeflate: false });
  const s = ws as unknown as Socket;
  ws.on('ping', () => s.onping?.());
  return s;
}

/** The server pings every 20 s; longer silence means the link is dead even if TCP disagrees. */
const SILENCE_MS = 50_000;
const REGISTER_MS = 10_000;
/** Long enough for every way of dial.ts. */
const DIAL_MS = 25_000;
/** Whoever waits this long should hear what is wrong. */
const SLOW_MS = 6000;
const OPEN = 1;
const ANSWER_MS = 5000;
const MAX_BACKOFF_MS = 30_000;
const CLOSE_REPLACED = 4001;

export interface Invitation { code: string; expiresAt: number }

export class SignalingClient {
  private ws: Socket | null = null;
  /** The server shows in a way that is seen here that it is still there. */
  private pulse = false;
  private heard = false;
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
    url: string,
    private readonly name: string,
    private readonly identity: Identity,
    private readonly events: SignalingEvents,
    /** Of the server, or a join code. Not needed once the server knows this identity. */
    private serverKey: string | null = null,
    private readonly about: () => Announcement = () => ({}),
    private readonly dial: Dial = () => direct(url),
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
    if (this.ws?.readyState === OPEN) this.ws.send(JSON.stringify(m));
  }

  private rest(): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = null;
  }

  private watch(ms: number): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.lost(), ms);
  }

  private connect(): void {
    this.retry = null;
    const ws = this.dial();
    this.ws = ws;
    this.pulse = this.heard = false;
    // Whatever stands in the way may also just say nothing.
    this.watch(DIAL_MS);
    const slow = setTimeout(() => ws === this.ws && ws.readyState !== OPEN && this.events.unreachable?.(), SLOW_MS);
    slow.unref();
    ws.onopen = () => {
      if (ws !== this.ws) return;
      this.watch(REGISTER_MS);
      this.send({
        t: 'host:register', v: PROTOCOL_VERSION, ...this.identity, name: this.name.slice(0, 64),
        ...(this.serverKey ? { serverKey: this.serverKey } : {}), pulse: true, ...this.about(),
      });
    };
    ws.onping = () => {
      if (ws !== this.ws) return;
      this.pulse = true;
      if (this.registered) this.watch(SILENCE_MS);
    };
    ws.onmessage = ({ data }) => {
      if (typeof data !== 'string' || ws !== this.ws) return;
      this.heard = true;
      if (this.registered && this.pulse) this.watch(SILENCE_MS);
      const m = parseFromServer(data);
      if (m) this.dispatch(m);
    };
    ws.onclose = (e: { code?: number }) => {
      if (ws !== this.ws) return;
      if (e.code === CLOSE_REPLACED) {
        this.drop();
        this.events.replaced();
      } else this.lost();
    };
    ws.onerror = () => {};
  }

  private dispatch(m: FromServer): void {
    switch (m.t) {
      case 'host:registered':
        this.registered = true;
        this.attempts = 0;
        this.patient = false;
        this.identity.hostId = m.hostId;
        this.pulse ||= m.pulse === true;
        // An older server gives no sign that a browser could see; then only the end of the connection tells.
        if (this.pulse) this.watch(SILENCE_MS);
        else this.rest();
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
      case 'client:connected': case 'client:woken': case 'pulse': break;
    }
  }

  private drop(): void {
    this.rest();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = null;
      ws.onping = null;
      ws.onerror = () => {};
      // close() lets the last frames (session:end) leave; terminate() covers a dead peer.
      if (ws.readyState === OPEN) {
        ws.close(1000);
        if (ws.terminate) setTimeout(() => ws.terminate!(), 1000).unref();
      } else if (ws.terminate) ws.terminate();
      else ws.close();
    }
    if (this.registered) {
      this.registered = false;
      this.events.offline();
    }
  }

  private lost(): void {
    const never = !this.heard;
    this.drop();
    if (this.stopped || this.retry) return;
    if (never) this.events.unreachable?.();
    const wait = this.patient ? PATIENT_MS : Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(this.attempts++, 10)) * (0.75 + Math.random() * 0.5);
    this.retry = setTimeout(() => this.connect(), wait);
  }
}
