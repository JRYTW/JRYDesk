import {
  lanProof,
  FEATURES,
  PERMISSION_KEYS,
  clientProof,
  codeProof,
  deriveKey,
  fromBase64Url,
  hostProof,
  parsePeerFromClient,
  parseToServer,
  randomToken,
  safeEqual,
  sdpMac,
  sessionKey,
  type AuthContext,
  type AuthFailReason,
  type AuthMethod,
  type Feature,
  type FromServer,
  type PeerFromClient,
  type PeerFromHost,
  type Permissions,
  type SignalErrorCode,
} from '@jrydesk/protocol';
import type { SocketLike } from '../src/session/connection.ts';

export interface FakeHostOptions {
  /** This is the way in from its own network. Without a key it never answers there. */
  lanKey?: string;
  id?: string;
  name?: string;
  password?: string;
  tokens?: Set<string>;
  methods?: AuthMethod[];
  iterations?: number;
  /** Answer connects with this error. */
  refuse?: SignalErrorCode | null;
  /** Fail every login with this. */
  failWith?: { reason: AuthFailReason; retryAfterMs?: number } | null;
  /** An impostor that accepts any login without knowing the password. */
  forgeProof?: boolean;
  /** A man in the middle that changes the offer. */
  tamperOffer?: boolean;
  acceptDelayMs?: number;
  /** Asks for this code after the password. */
  code?: string | null;
  features?: readonly Feature[];
  permissions?: Permissions;
  /** Neighbours that can wake this PC; it is online afterwards. */
  helpers?: number;
}
const ALL = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true])) as Permissions;

/** Signaling server and host in one, behind a pretend WebSocket. For tests and the demo page only. */
export class FakeHost {
  readonly o: Required<Omit<FakeHostOptions, 'lanKey'>> & Pick<FakeHostOptions, 'lanKey'>;
  readonly received: PeerFromClient[] = [];
  connects = 0;
  readonly asked: object[] = [];
  socket: SocketLike | null = null;
  ctx: AuthContext | null = null;
  session: Uint8Array | null = null;
  /** Set while a code is awaited. */
  private awaiting: { mac: string } | null = null;
  wakes = 0;
  private sessionId = '';
  private salt = randomToken(16);

  constructor(o: FakeHostOptions = {}) {
    this.o = {
      id: '123456789', name: '書房電腦', password: 'correct', tokens: new Set(), methods: ['password', 'token', 'prompt'],
      iterations: 50_000, refuse: null, failWith: null, forgeProof: false, tamperOffer: false, acceptDelayMs: 0,
      code: null, features: FEATURES, permissions: ALL, helpers: 0, ...o,
    };
  }

  /** Overridden by the demo to offer real WebRTC; tests offer a dummy SDP. */
  protected onAuthenticated(): void {
    this.offer('v=0\r\noffer');
  }
  protected onPeerMessage(_msg: PeerFromClient): void {}
  protected onLeft(): void {}

  /** A login that this PC will accept. */
  addToken(): string {
    const token = randomToken();
    this.o.tokens.add(token);
    return token;
  }

  proofs = 0;
  openSocket = (): SocketLike => {
    const socket: SocketLike = {
      readyState: 0, onopen: null, onmessage: null, onclose: null, onerror: null,
      send: (data) => setTimeout(() => void this.onClient(socket, data)),
      close: () => {
        socket.readyState = 3;
        if (this.socket === socket) this.onLeft();
      },
    };
    setTimeout(() => {
      if (socket.readyState !== 0) return;
      socket.readyState = 1;
      socket.onopen?.(undefined as never);
    });
    return socket;
  };

  emit(msg: FromServer): void {
    const socket = this.socket;
    const data = JSON.stringify(msg);
    setTimeout(() => socket?.readyState === 1 && socket.onmessage?.({ data } as MessageEvent));
  }
  relay(data: PeerFromHost): void {
    this.emit({ t: 'relay', sessionId: this.sessionId, data });
  }
  offer(sdp: string): void {
    const mac = this.session ? sdpMac(this.session, 'offer', sdp) : '';
    this.relay({ t: 'sdp', type: 'offer', sdp: this.o.tamperOffer ? `${sdp}\r\na=fingerprint:evil` : sdp, mac });
  }
  dropSocket(): void {
    const s = this.socket;
    if (!s) return;
    s.readyState = 3;
    s.onclose?.(undefined as never);
  }

  private async onClient(socket: SocketLike, data: string): Promise<void> {
    const msg = parseToServer(data);
    if (!msg) throw new Error(`client sent an invalid message: ${data.slice(0, 80)}`);
    if (msg.t === 'client:prove') {
      this.proofs++;
      if (this.o.lanKey) this.socket = socket, this.emit({ t: 'client:proof', mac: lanProof(this.o.lanKey, msg.hostId, msg.nonce) });
      return;
    }
    if (msg.t === 'client:connect') {
      this.connects++;
      this.asked.push(msg);
      this.socket = socket;
      if (this.o.refuse) return this.emit({ t: 'error', code: this.o.refuse });
      if (msg.hostId !== this.o.id) return this.emit({ t: 'error', code: 'host-offline' });
      this.sessionId = randomToken(12);
      this.session = null;
      this.emit({ t: 'client:connected', sessionId: this.sessionId, iceServers: [] });
    } else if (msg.t === 'client:wake') {
      this.wakes++;
      const { helpers } = this.o;
      // It takes a while to start.
      if (helpers) setTimeout(() => (this.o.refuse = null), this.o.acceptDelayMs * 4);
      const answer: FromServer = helpers ? { t: 'client:woken', helpers } : { t: 'error', code: 'no-helper' };
      setTimeout(() => socket.readyState === 1 && socket.onmessage?.({ data: JSON.stringify(answer) } as MessageEvent));
    } else if (msg.t === 'relay') {
      const peer = parsePeerFromClient(msg.data);
      if (!peer) throw new Error('client sent an invalid peer message');
      this.received.push(peer);
      await this.onPeer(peer);
    } else if (msg.t === 'session:end') this.onLeft();
  }

  private async onPeer(msg: PeerFromClient): Promise<void> {
    if (msg.t === 'hello') {
      this.ctx = { hostId: this.o.id, method: 'password', clientNonce: msg.clientNonce, hostNonce: randomToken(24), deviceId: msg.deviceId };
      this.relay({
        t: 'challenge', hostNonce: this.ctx.hostNonce, salt: this.salt, iterations: this.o.iterations, hostName: this.o.name, methods: this.o.methods,
      });
    } else if (msg.t === 'auth') await this.onAuth(msg.method, msg.mac);
    else if (msg.t === 'code') this.onCode(msg.mac);
    else this.onPeerMessage(msg);
  }

  private async onAuth(method: AuthMethod, mac: string): Promise<void> {
    const ctx = (this.ctx = { ...this.ctx!, method });
    if (this.o.failWith) return this.relay({ t: 'auth-fail', ...this.o.failWith });
    const { permissions } = this.o;
    if (method === 'prompt') {
      this.relay({ t: 'auth-pending' });
      setTimeout(() => {
        this.relay({ t: 'auth-ok', mac: '', permissions });
        this.onAuthenticated();
      }, this.o.acceptDelayMs);
      return;
    }
    const keys = method === 'password' ? [await deriveKey(this.o.password, this.salt, this.o.iterations)] : [...this.o.tokens].map(fromBase64Url);
    let key = keys.find((k) => safeEqual(clientProof(k, ctx), mac));
    if (!key && this.o.forgeProof) key = new Uint8Array(32);
    if (!key) return this.relay({ t: 'auth-fail', reason: 'wrong-credentials' });
    this.session = sessionKey(key, ctx);
    const proof = hostProof(key, ctx);
    if (method === 'password' && this.o.code) {
      this.awaiting = { mac: proof };
      return this.relay({ t: 'auth-code', mac: proof, retry: false });
    }
    this.relay({ t: 'auth-ok', mac: proof, permissions });
    this.onAuthenticated();
  }

  private onCode(mac: string): void {
    if (!this.awaiting) throw new Error('nobody asked for a code');
    if (mac !== codeProof(this.session!, this.o.code!)) return this.relay({ t: 'auth-code', mac: this.awaiting.mac, retry: true });
    this.relay({ t: 'auth-ok', mac: this.awaiting.mac, permissions: this.o.permissions });
    this.awaiting = null;
    this.onAuthenticated();
  }
}
