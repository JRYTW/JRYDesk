import {
  CHANNEL,
  PROTOCOL_VERSION,
  lanProof,
  randomToken,
  parseControlFromHost,
  parseFromServer,
  parsePeerFromHost,
  type AuthFailReason,
  type AuthMethod,
  type ControlFromClient,
  type ControlFromHost,
  type Feature,
  type IceCandidate,
  type IceServer,
  type InputMessage,
  type PeerFromClient,
  type Permissions,
  type SessionEndReason,
  type ToServer,
} from '@jrydesk/protocol';
import type { FailureCode } from './failures.ts';
import { Handshake, type Challenge, type Credential } from './handshake.ts';

/** The part of WebSocket that is used, so that tests can supply their own. */
export interface SocketLike {
  readyState: number;
  onopen: ((e: never) => void) | null;
  onmessage: ((e: MessageEvent) => void) | null;
  onclose: ((e: never) => void) | null;
  onerror: ((e: never) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface ConnectionDeps {
  openSocket(): SocketLike;
  createPeer(iceServers: IceServer[]): RTCPeerConnection;
  /** Tells the server who asks. The computer itself never hears it. */
  pass?(): string | null | Promise<string | null>;
  /** The computer itself, when it is on the same network. */
  door?(): Door | null;
}

/** At once when the pass is at hand. */
export function withPass({ pass }: ConnectionDeps, send: (o: { pass?: string }) => void): void | Promise<void> {
  const mine = pass?.() ?? null;
  const go = (p: string | null) => send(p ? { pass: p } : {});
  return mine instanceof Promise ? mine.then(go, () => go(null)) : go(mine);
}

/** `key` is what the computer proves itself with. */
export interface Door { key: string; open(): SocketLike }

export interface ConnectionEvents {
  challenge(c: Challenge): void;
  pending(): void;
  code(retry: boolean): void;
  authenticated(method: AuthMethod, permissions: Permissions): void;
  authFailed(reason: AuthFailReason, retryAfterMs?: number): void;
  stream(stream: MediaStream): void;
  control(msg: ControlFromHost): void;
  fileChannel(ch: RTCDataChannel): void;
  tunnelChannel(ch: RTCDataChannel): void;
  /** ICE lost contact; it may still come back. */
  unstable(value: boolean): void;
  /** The computer did not answer on this network; it goes on through the server. */
  doorMissed(): void;
  /** Final. Sent once; the connection is closed. */
  closed(code: FailureCode): void;
}

/** On the same network the answer is a matter of milliseconds. */
const DOOR_MS = 800;
const SERVER_TIMEOUT_MS = 10_000;
const CHALLENGE_TIMEOUT_MS = 10_000;
const AUTH_TIMEOUT_MS = 20_000;
const PROMPT_TIMEOUT_MS = 45_000;
const MEDIA_TIMEOUT_MS = 25_000;
const UNSTABLE_LIMIT_MS = 6_000;
const INPUT_BACKLOG_BYTES = 8 * 1024;
/** Candidates are not authenticated, so a hostile server must not be able to pile them up. */
const MAX_CANDIDATES = 500;

/** One attempt: signaling, authentication, WebRTC. Never reused; reconnecting makes a new one. */
export class HostConnection {
  private readonly hostId: string;
  private readonly deps: ConnectionDeps;
  private readonly ev: ConnectionEvents;
  private readonly handshake: Handshake;
  private socket: SocketLike | null = null;
  private sessionId: string | null = null;
  private iceServers: IceServer[] = [];
  private isClosed = false;
  private established = false;
  /** Without the server, from one device to the other. */
  direct = false;
  private doorTimer: ReturnType<typeof setTimeout> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private unstableTimer: ReturnType<typeof setTimeout> | undefined;

  private input: RTCDataChannel | null = null;
  private control: RTCDataChannel | null = null;
  private remoteReady = false;
  private answerSent = false;
  private remoteIce: (IceCandidate | null)[] = [];
  private candidates = 0;
  private localIce: (IceCandidate | null)[] = [];
  private queue: Promise<void> = Promise.resolve();
  peer: RTCPeerConnection | null = null;

  constructor(opts: { hostId: string; deviceId: string; clientName: string; features: readonly Feature[] }, deps: ConnectionDeps, ev: ConnectionEvents) {
    this.hostId = opts.hostId;
    this.deps = deps;
    this.ev = ev;
    this.handshake = new Handshake(opts, {
      send: (m) => this.relay(m),
      challenge: (c) => {
        this.clearTimer();
        ev.challenge(c);
      },
      pending: () => {
        this.arm(PROMPT_TIMEOUT_MS, 'auth:timeout');
        ev.pending();
      },
      code: (retry) => {
        this.clearTimer();
        ev.code(retry);
      },
      authenticated: (method, permissions, iceServers) => {
        if (iceServers) this.iceServers = iceServers;
        this.arm(MEDIA_TIMEOUT_MS, 'webrtc-failed');
        ev.authenticated(method, permissions);
      },
      failed: (reason, retry) => {
        this.clearTimer();
        ev.authFailed(reason, retry);
      },
      untrusted: (code) => this.fail(code, 'auth-failed'),
    });
  }

  get closed(): boolean {
    return this.isClosed;
  }
  /** True while the host waits for (another) password. */
  get readyForCredential(): boolean {
    return !this.isClosed && this.handshake.readyForCredential;
  }

  get readyForCode(): boolean {
    return !this.isClosed && this.handshake.readyForCode;
  }

  start(): void {
    const door = this.deps.door?.();
    if (door) this.knock(door);
    else this.enter();
  }

  /** First at the computer itself. Whatever goes wrong there leads to the server. */
  private knock(door: Door): void {
    const nonce = randomToken(16);
    let proven = false;
    let socket: SocketLike;
    const miss = () => {
      clearTimeout(this.doorTimer);
      if (this.isClosed || this.direct) return;
      if (socket) {
        socket.onopen = socket.onmessage = socket.onclose = null;
        socket.close();
      }
      this.socket = null;
      this.ev.doorMissed();
      this.enter();
    };
    this.doorTimer = setTimeout(miss, DOOR_MS);
    try {
      socket = this.socket = door.open();
    } catch {
      return;
    }
    socket.onopen = () => this.sendServer({ t: 'client:prove', v: PROTOCOL_VERSION, hostId: this.hostId, nonce });
    socket.onclose = miss;
    socket.onmessage = (e) => {
      const msg = typeof e.data === 'string' ? parseFromServer(e.data) : null;
      if (!proven) {
        // Someone else has this address here.
        if (msg?.t !== 'client:proof' || msg.mac !== lanProof(door.key, this.hostId, nonce)) return miss();
        proven = true;
        this.sendServer({ t: 'client:connect', v: PROTOCOL_VERSION, hostId: this.hostId });
      } else if (msg?.t === 'client:connected') {
        clearTimeout(this.doorTimer);
        this.direct = true;
        socket.onmessage = (m) => this.onServer(m.data);
        socket.onclose = () => this.onSocketClosed(true);
        this.onServer(e.data);
      } else miss();
    };
  }

  private onSocketClosed(opened: boolean): void {
    this.socket = null;
    // Picture and input do not pass through the server, so an established session goes on without it.
    if (!this.established) this.fail(opened ? 'signal-lost' : 'server-unreachable');
  }

  private enter(): void {
    this.arm(SERVER_TIMEOUT_MS, 'server-unreachable');
    let socket: SocketLike;
    try {
      socket = this.deps.openSocket();
    } catch {
      // Reported later so that callers never see events before start() returns.
      this.arm(0, 'server-unreachable');
      return;
    }
    this.socket = socket;
    let opened = false;
    socket.onopen = () => {
      opened = true;
      void withPass(this.deps, (pass) => this.sendServer({ t: 'client:connect', v: PROTOCOL_VERSION, hostId: this.hostId, ...pass }));
    };
    socket.onmessage = (e) => this.onServer(e.data);
    socket.onclose = () => this.onSocketClosed(opened);
  }

  async authenticate(cred: Credential): Promise<void> {
    if (!this.readyForCredential) return;
    this.arm(cred.method === 'prompt' ? PROMPT_TIMEOUT_MS : AUTH_TIMEOUT_MS, 'no-response');
    await this.handshake.authenticate(cred);
  }

  submitCode(code: string): void {
    this.arm(AUTH_TIMEOUT_MS, 'no-response');
    this.handshake.submitCode(code);
  }

  /** Called once the host's welcome has arrived: from here on only the peer connection matters. */
  markEstablished(): void {
    this.established = true;
    this.clearTimer();
  }

  sendInput(msg: InputMessage): boolean {
    return send(this.input, msg);
  }
  sendControl(msg: ControlFromClient): boolean {
    return send(this.control, msg);
  }
  get inputCongested(): boolean {
    return (this.input?.bufferedAmount ?? 0) > INPUT_BACKLOG_BYTES;
  }
  /** False when the peer connection is already known to be dead. */
  get alive(): boolean {
    const s = this.peer?.connectionState;
    return !this.isClosed && this.control?.readyState === 'open' && s !== 'failed' && s !== 'closed' && s !== 'disconnected';
  }

  /** Ends the session on purpose, without a `closed` event. */
  close(reason: SessionEndReason = 'client-left', sayBye = true): void {
    if (this.isClosed) return;
    const bye = sayBye && this.sendControl({ t: 'bye' });
    this.shutdown(reason, bye ? 200 : 0);
  }

  private fail(code: FailureCode, reason: SessionEndReason = 'error'): void {
    if (this.isClosed) return;
    this.shutdown(reason, 0);
    this.ev.closed(code);
  }

  private shutdown(reason: SessionEndReason, delay: number): void {
    this.isClosed = true;
    this.clearTimer();
    clearTimeout(this.doorTimer);
    clearTimeout(this.unstableTimer);
    this.handshake.dispose();
    if (this.sessionId) this.sendServer({ t: 'session:end', sessionId: this.sessionId, reason });
    const { socket, peer } = this;
    this.socket = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null;
      socket.close();
    }
    if (peer) {
      peer.onicecandidate = peer.ontrack = peer.ondatachannel = peer.onconnectionstatechange = null;
      for (const ch of [this.input, this.control]) if (ch) ch.onclose = ch.onmessage = null;
      // A moment for `bye` and the last button releases to leave.
      if (delay) setTimeout(() => peer.close(), delay);
      else peer.close();
    }
  }

  private arm(ms: number, code: FailureCode): void {
    this.clearTimer();
    this.timer = setTimeout(() => this.fail(code, 'timeout'), ms);
  }
  private clearTimer(): void {
    clearTimeout(this.timer);
  }

  private sendServer(msg: ToServer): void {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(msg));
  }
  private relay(data: PeerFromClient): void {
    if (this.sessionId) this.sendServer({ t: 'relay', sessionId: this.sessionId, data });
  }

  private onServer(data: unknown): void {
    const msg = typeof data === 'string' ? parseFromServer(data) : null;
    if (!msg || this.isClosed) return;
    switch (msg.t) {
      case 'client:connected':
        if (this.sessionId) return;
        this.sessionId = msg.sessionId;
        this.iceServers = msg.iceServers;
        this.arm(CHALLENGE_TIMEOUT_MS, 'no-response');
        this.handshake.start();
        return;
      case 'error':
        if (!this.established) this.fail(`signal:${msg.code}`);
        return;
      case 'session:end':
        if (msg.sessionId === this.sessionId) this.onSessionEnd(msg.reason);
        return;
      case 'relay':
        if (msg.sessionId === this.sessionId) this.onPeer(msg.data);
        return;
      default:
        return;
    }
  }

  private onSessionEnd(reason: SessionEndReason): void {
    this.sessionId = null;
    // Only explicit decisions end a running session; `host-left` just means the host lost the server.
    const decided = reason === 'closed-by-host' || reason === 'replaced' || reason === 'busy';
    if (!this.established || decided) this.fail(`end:${reason}`);
  }

  private onPeer(data: unknown): void {
    const msg = parsePeerFromHost(data);
    if (!msg) return;
    if (msg.t === 'sdp') {
      if (!this.handshake.acceptOffer(msg.sdp, msg.mac)) return;
      this.enqueue(() => this.answer(msg.sdp));
    } else if (msg.t === 'ice') {
      if (!this.handshake.authenticated || this.candidates >= MAX_CANDIDATES) return;
      this.candidates++;
      this.enqueue(async () => {
        if (!this.remoteReady) this.remoteIce.push(msg.candidate);
        else await this.addIce(msg.candidate);
      });
    } else {
      this.handshake.handle(msg);
    }
  }

  private enqueue(job: () => Promise<void>): void {
    this.queue = this.queue.then(async () => {
      if (this.isClosed) return;
      try {
        await job();
      } catch {
        this.fail('webrtc-failed');
      }
    });
  }

  private async answer(sdp: string): Promise<void> {
    const pc = this.peer ?? this.createPeer();
    await pc.setRemoteDescription({ type: 'offer', sdp });
    this.remoteReady = true;
    for (const c of this.remoteIce.splice(0)) await this.addIce(c);
    await pc.setLocalDescription(await pc.createAnswer());
    if (this.isClosed) return;
    // The MAC must cover exactly the text that is sent.
    const local = pc.localDescription!.sdp;
    this.relay({ t: 'sdp', type: 'answer', sdp: local, mac: this.handshake.signAnswer(local) });
    this.answerSent = true;
    for (const candidate of this.localIce.splice(0)) this.relay({ t: 'ice', candidate });
  }

  private async addIce(c: IceCandidate | null): Promise<void> {
    try {
      await this.peer?.addIceCandidate(c ?? undefined);
    } catch {
      // One unusable candidate (an unresolvable .local name, say) does not doom the others.
    }
  }

  private createPeer(): RTCPeerConnection {
    const pc = this.deps.createPeer(this.iceServers);
    this.peer = pc;
    const stream = new MediaStream();
    pc.ontrack = (e) => {
      // Smallest possible delay instead of smooth playback.
      const r = e.receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null; playoutDelayHint?: number };
      if ('jitterBufferTarget' in r) r.jitterBufferTarget = 0;
      else if ('playoutDelayHint' in r) (r as { playoutDelayHint: number }).playoutDelayHint = 0;
      stream.addTrack(e.track);
      this.ev.stream(stream);
    };
    pc.onicecandidate = (e) => {
      const candidate = e.candidate?.candidate
        ? { candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex }
        : null;
      if (this.answerSent) this.relay({ t: 'ice', candidate });
      else this.localIce.push(candidate);
    };
    pc.ondatachannel = (e) => this.adoptChannel(e.channel);
    pc.onconnectionstatechange = () => {
      clearTimeout(this.unstableTimer);
      const s = pc.connectionState;
      if (s === 'failed') this.fail(this.established ? 'connection-lost' : 'webrtc-failed');
      else if (s === 'closed') this.fail('connection-lost');
      else if (s === 'disconnected') {
        this.ev.unstable(true);
        this.unstableTimer = setTimeout(() => this.fail('connection-lost'), UNSTABLE_LIMIT_MS);
      } else if (s === 'connected') this.ev.unstable(false);
    };
    return pc;
  }

  private adoptChannel(ch: RTCDataChannel): void {
    if (ch.label === CHANNEL.input) this.input = ch;
    else if (ch.label === CHANNEL.control) {
      this.control = ch;
      ch.onmessage = (e) => {
        const msg = typeof e.data === 'string' ? parseControlFromHost(e.data) : null;
        if (!msg || this.isClosed) return;
        if (msg.t === 'bye') this.fail(`bye:${msg.reason}`, 'client-left');
        else this.ev.control(msg);
      };
      ch.onclose = () => this.fail('connection-lost');
    } else if (ch.label === CHANNEL.file) {
      ch.binaryType = 'arraybuffer';
      this.ev.fileChannel(ch);
    } else if (ch.label === CHANNEL.tunnel) {
      ch.binaryType = 'arraybuffer';
      this.ev.tunnelChannel(ch);
    }
  }
}

function send(ch: RTCDataChannel | null, msg: object): boolean {
  if (ch?.readyState !== 'open') return false;
  try {
    ch.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}
