import {
  clientProof,
  codeProof,
  deriveKey,
  fromBase64Url,
  hostProof,
  randomToken,
  safeEqual,
  sdpMac,
  sessionKey,
  type AuthContext,
  type AuthFailReason,
  type AuthMethod,
  type Feature,
  type IceServer,
  type PeerFromClient,
  type PeerFromHost,
  type Permissions,
} from '@jrydesk/protocol';

export type Credential =
  | { method: 'password'; password: string }
  | { method: 'token'; token: string }
  | { method: 'prompt' };

export type Challenge = Extract<PeerFromHost, { t: 'challenge' }>;

export interface HandshakeEvents {
  send(msg: PeerFromClient): void;
  challenge(c: Challenge): void;
  pending(): void;
  /** The password was right, and the host has proved that it knows it too; now it wants a code. `retry`: the last one was wrong. */
  code(retry: boolean): void;
  authenticated(method: AuthMethod, permissions: Permissions, iceServers?: IceServer[]): void;
  /** After wrong-credentials another authenticate() on the same challenge is allowed. */
  failed(reason: AuthFailReason, retryAfterMs?: number): void;
  /** The other side is not who it should be. The session must be torn down. */
  untrusted(code: 'host-unverified' | 'offer-tampered'): void;
}

type State = 'new' | 'hello' | 'challenged' | 'deriving' | 'waiting' | 'code' | 'done' | 'dead';

/** Client side of guide section 3.2. Knows nothing about sockets or WebRTC. */
export class Handshake {
  private state: State = 'new';
  private ctx: AuthContext;
  private challenge: Challenge | null = null;
  private key: Uint8Array | null = null;
  private session: Uint8Array | null = null;
  private attempt = 0;
  private readonly clientName: string;
  private readonly features: readonly Feature[];
  private readonly ev: HandshakeEvents;

  constructor(opts: { hostId: string; deviceId: string; clientName: string; features: readonly Feature[] }, ev: HandshakeEvents) {
    this.ctx = { hostId: opts.hostId, deviceId: opts.deviceId, method: 'prompt', clientNonce: randomToken(24), hostNonce: '' };
    this.clientName = opts.clientName;
    this.features = opts.features;
    this.ev = ev;
  }

  get authenticated(): boolean {
    return this.state === 'done';
  }
  get readyForCredential(): boolean {
    return this.state === 'challenged';
  }

  get readyForCode(): boolean {
    return this.state === 'code';
  }

  start(): void {
    this.state = 'hello';
    this.ev.send({ t: 'hello', clientNonce: this.ctx.clientNonce, clientName: this.clientName, deviceId: this.ctx.deviceId, features: [...this.features] });
  }

  async authenticate(cred: Credential): Promise<void> {
    const c = this.challenge;
    if (this.state !== 'challenged' || !c) return;
    // A token is tried even if not listed; a password or prompt must have been offered.
    if (cred.method !== 'token' && !c.methods.includes(cred.method)) {
      this.ev.failed('method-disabled');
      return;
    }
    this.state = 'deriving';
    const attempt = ++this.attempt;
    this.ctx = { ...this.ctx, method: cred.method };
    let key: Uint8Array | null = null;
    if (cred.method === 'password') key = await deriveKey(cred.password, c.salt, c.iterations);
    else if (cred.method === 'token') key = fromBase64Url(cred.token);
    if (attempt !== this.attempt || (this.state as State) !== 'deriving') return;
    this.key = key;
    this.state = 'waiting';
    this.ev.send({ t: 'auth', method: cred.method, mac: key ? clientProof(key, this.ctx) : '' });
  }

  submitCode(code: string): void {
    if (this.state !== 'code' || !this.session) return;
    this.state = 'waiting';
    this.ev.send({ t: 'code', mac: codeProof(this.session, code) });
  }

  handle(msg: PeerFromHost): void {
    switch (msg.t) {
      case 'challenge':
        if (this.state !== 'hello') return;
        this.challenge = msg;
        this.ctx = { ...this.ctx, hostNonce: msg.hostNonce };
        this.state = 'challenged';
        this.ev.challenge(msg);
        return;
      case 'auth-pending':
        if (this.state === 'waiting') this.ev.pending();
        return;
      case 'auth-code':
        if (this.state !== 'waiting' || this.ctx.method !== 'password') return;
        // An impostor would only want to collect codes.
        if (!this.prove(msg.mac)) return;
        this.state = 'code';
        this.ev.code(msg.retry);
        return;
      case 'auth-ok':
        if (this.state !== 'waiting') return;
        if (this.ctx.method !== 'prompt' && !this.prove(msg.mac)) return;
        this.key = null;
        this.state = 'done';
        this.ev.authenticated(this.ctx.method, msg.permissions, msg.iceServers);
        return;
      case 'auth-fail':
        if (this.state !== 'waiting') return;
        this.key = this.session = null;
        this.state = 'challenged';
        this.ev.failed(msg.reason, msg.retryAfterMs);
        return;
      default:
        return;
    }
  }

  /** Checks that the host knows the key as well. Aborts when it does not. */
  private prove(mac: string): boolean {
    if (!this.key || !safeEqual(mac, hostProof(this.key, this.ctx))) {
      this.abort('host-unverified');
      return false;
    }
    this.session = sessionKey(this.key, this.ctx);
    return true;
  }

  /** True only for an offer that belongs to this authenticated session. Aborts on a bad MAC. */
  acceptOffer(sdp: string, mac: string): boolean {
    if (this.state !== 'done') return false;
    if (this.ctx.method === 'prompt') return true;
    if (this.session && safeEqual(mac, sdpMac(this.session, 'offer', sdp))) return true;
    this.abort('offer-tampered');
    return false;
  }

  signAnswer(sdp: string): string {
    return this.session ? sdpMac(this.session, 'answer', sdp) : '';
  }

  dispose(): void {
    this.state = 'dead';
    this.attempt++;
    this.key = this.session = null;
  }

  private abort(code: 'host-unverified' | 'offer-tampered'): void {
    this.dispose();
    this.ev.untrusted(code);
  }
}
