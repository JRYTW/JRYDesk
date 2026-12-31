import { t } from '@jrydesk/i18n';
import {
  AUTO_CLIP_BYTES,
  FEATURES,
  MAX_CHAT_CHARS,
  MAX_CLIPBOARD_CHARS,
  PERMISSION_KEYS,
  PROTOCOL_VERSION,
  parseFromServer,
  type AuthFailReason,
  type AuthMethod,
  type ControlFromHost,
  type DeskPlace,
  type DisplayInfo,
  type Feature,
  type Offer,
  type PermissionKey,
  type Permissions,
  type Person,
  type QualityPreset,
  type NavKey,
  type SystemAction,
  type LanInfo,
  type WakeInfo,
} from '@jrydesk/protocol';
import type { DrawMessage } from '../input/pen.ts';
import { InputSender } from '../input/sender.ts';
import type { DeskTunnel } from '../desktop/bridge.ts';
import type { AppStorage } from '../lib/storage.ts';
import { ClipLink, NO_CLIP, type ClipState } from './clip.ts';
import { HostConnection, withPass, type ConnectionDeps } from './connection.ts';
import type { FailureCode } from './failures.ts';
import { FileManager, type FilesState } from './files.ts';
import type { Challenge, Credential } from './handshake.ts';
import type { Recording, StartRecording } from './recorder.ts';
import type { Saved } from './sinks.ts';
import { SlowWatch, StatsReader, type LinkStats } from './stats.ts';
import { TunnelClient, type TunnelState } from './tunnel.ts';

export type Phase =
  | 'idle'
  | 'connecting'
  | 'auth' // password form
  | 'verifying'
  | 'code' // form for the code of the authenticator app
  | 'waking' // magic packets are on their way, trying until it answers
  | 'pending' // someone must press Accept on the PC
  | 'starting' // authenticated, waiting for the picture
  | 'connected'
  | 'reconnecting'
  | 'ended';

export interface ChatItem {
  id: number;
  mine: boolean;
  text: string;
  at: number;
}

export interface Toast {
  id: number;
  text: string;
  /** Offers to copy this text. */
  copy?: string;
  actions?: { label: string; run(): void }[];
  /** Until the user closes it. */
  stay?: boolean;
  /** Takes the place of the last one with this key. */
  key?: string;
}

/** `there`: the PC can do it. Whether it lets this device is in the permissions. */
export type Features = ReadonlySet<Feature>;

export interface SessionState {
  phase: Phase;
  hostId: string;
  hostName: string;
  methods: AuthMethod[];
  error: FailureCode | null;
  /** Epoch ms until which the host refuses passwords. */
  lockedUntil: number;
  /** Epoch ms until which the host shows no further accept dialog. */
  promptBlockedUntil: number;
  /** False when nothing proved the identity of the host (prompt login). */
  verified: boolean;
  permissions: Permissions;
  displays: DisplayInfo[];
  activeDisplayId: string;
  quality: QualityPreset;
  audio: boolean;
  unstable: boolean;
  rttMs: number | null;
  stream: MediaStream | null;
  chat: ChatItem[];
  unread: number;
  clipboard: { text: string; at: number } | null;
  files: FilesState;
  toasts: Toast[];
  /** What both sides can do beyond 2.0. */
  features: Features;
  /** Everyone at this PC, with this device. */
  people: Person[];
  you: string;
  /** What the screen shows when it is not the desktop. `service`: it can be seen and used from here. */
  desk: { where: DeskPlace; service: boolean };
  /** The screen of the PC is black for the people in front of it. */
  privacy: boolean;
  clip: ClipState;
  recording: { since: number } | null;
  tunnel: TunnelState | null;
  /** Windows has just been signed in to: the connection moves to the desktop of the user. */
  handoff: boolean;
  /** Epoch ms until which a sleeping PC gets the chance to answer. */
  wakeUntil: number;
  /** Epoch ms at which the computer ends this connection; null: it may last. */
  endsAt: number | null;
}

const NO_PERMISSIONS = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, false])) as Permissions;
const AT_DESKTOP: SessionState['desk'] = { where: 'user', service: false };

const initial = (files: FilesState): SessionState => ({
  phase: 'idle', hostId: '', hostName: '', methods: [], error: null, lockedUntil: 0, promptBlockedUntil: 0, verified: false,
  permissions: NO_PERMISSIONS, displays: [], activeDisplayId: '', quality: 'balanced', audio: false, unstable: false,
  rttMs: null, stream: null, chat: [], unread: 0, clipboard: null, files, toasts: [],
  features: new Set(), people: [], you: '', desk: AT_DESKTOP, privacy: false, clip: NO_CLIP, recording: null, tunnel: null, handoff: false, wakeUntil: 0, endsAt: null,
});

const BACKOFF_MS = [400, 1500, 3000, 6000, 10_000, 15_000];
const RATE_LIMIT_WAIT_MS = 20_000;
/** The server allows 20 connects a minute per address, which other devices may share. */
const MAX_ATTEMPTS_PER_MINUTE = 10;
const MAX_WAKE_ATTEMPTS_PER_MINUTE = 18;
/** Resume tokens live for ten minutes after a drop. */
const RECONNECT_WINDOW_MS = 10 * 60_000;
/** After it did not answer on this network, or no picture came that way. */
const DOOR_REST_MS = 5 * 60_000;
const PING_MS = 3000;
const WATCH_MS = 1000;
const RESUME_PROBE_MS = 2500;
const TRUST_REPLY_MS = 5000;
/** Each may hold the only copy of a recording, so there is room for many. */
const MAX_WAITING_TOASTS = 30;
const WAKE_MS = 90_000;
const WAKE_EVERY_MS = 3000;
/** When to say that the time runs out. */
const NOTICES_MS = [5 * 60_000, 60_000];

/** Failures that a later attempt may get past. */
const TRANSIENT: ReadonlySet<FailureCode> = new Set<FailureCode>([
  'signal:host-offline', 'signal:host-busy', 'signal:rate-limited', 'server-unreachable', 'signal-lost', 'no-response',
  'webrtc-failed', 'connection-lost', 'end:host-left', 'end:timeout', 'end:error', 'end:client-left', 'auth:timeout', 'bye:handoff',
]);
/** What a PC that is still starting looks like from here. */
const ASLEEP: ReadonlySet<FailureCode> = new Set<FailureCode>(['signal:host-offline', 'signal:rate-limited', 'server-unreachable', 'signal-lost', 'no-response']);

/** What only some platforms have. */
export interface Platform {
  /** Records the screen; without it there is no recording. */
  record?: StartRecording;
  tunnel?: DeskTunnel;
  /** So many bytes come to the clipboard by themselves, if not AUTO_CLIP_BYTES. */
  autoClip?: number;
  /** Something was copied on the PC: it can be fetched, has arrived, or could not be fetched. */
  clipArrived(offer: NonNullable<ClipState['offer']>): void;
  printArrived(offer: Offer, saved: Saved): void;
  /** Wakes a computer on the network of this device. */
  wakeNearby?(): Promise<void>;
  /** Where the computer can be found on its network, for ConnectionDeps.door. */
  saveLan?(lan: LanInfo): void;
  /** Proves the plan of this device to the computer. */
  badge?(): Promise<string | null>;
  /** Where a better plan can be had. */
  openPlan?(): void;
}

/** The one session of this app: login, tokens, reconnecting, and everything the screens show. */
export class SessionController {
  private readonly storage: AppStorage;
  private readonly deps: ConnectionDeps;
  private readonly clientName: string;
  private readonly offered: Feature[];
  private current: SessionState;
  private listeners = new Set<() => void>();

  private conn: HostConnection | null = null;
  /** Waits for the challenge; dropped as soon as it has been used. */
  private credential: Credential | null = null;
  private usedToken: 'resume' | 'trusted' | null = null;
  private trustWanted = false;
  private trustAskedAt = 0;
  private wantedDisplay: string | null = null;
  private wantedQuality: QualityPreset | null = null;

  private lostAt = 0;
  private attempt = 0;
  private attempts: number[] = [];
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private watchTimer: ReturnType<typeof setInterval> | undefined;
  private probeTimer: ReturnType<typeof setTimeout> | undefined;
  private pings = new Map<number, number>();
  private nextId = 1;
  private chatOpen = false;
  private stats = new StatsReader();
  private recorder: Promise<Recording> | null = null;
  private noDoorUntil = 0;
  private wakeSocket: { close(): void } | null = null;
  private limitTimers: ReturnType<typeof setTimeout>[] = [];
  private badge = '';

  readonly input: InputSender;
  readonly files: FileManager;
  readonly clip: ClipLink;
  readonly tunnel: TunnelClient | null = null;
  /** Opens the place where a better plan can be had. */
  readonly openPlan: (() => void) | undefined;
  private readonly platform: Platform;
  onCursor: ((x: number, y: number, inside: boolean) => void) | null = null;
  /** Takes over text copied on the PC; without it a message offers to copy it. */
  onClipboard: ((text: string) => void) | null = null;

  constructor(opts: { storage: AppStorage; deps: ConnectionDeps; clientName: string; platform?: (session: SessionController) => Platform }) {
    this.storage = opts.storage;
    this.deps = opts.deps;
    this.clientName = opts.clientName.slice(0, 64);
    this.files = new FileManager(() => this.set({ files: this.files.state }));
    this.current = initial(this.files.state);
    this.clip = new ClipLink({
      files: this.files,
      send: (m) => this.conn?.sendControl(m) ?? false,
      changed: (clip) => this.set({ clip }),
      auto: () => (this.storage.prefs().syncClipboard ? this.platform.autoClip ?? AUTO_CLIP_BYTES : 0),
      arrived: (offer) => this.platform.clipArrived(offer),
      printed: (offer, saved) => this.platform.printArrived(offer, saved),
      printGone: (id) => this.dismissKey(`print ${id}`),
    });
    this.platform = opts.platform?.(this) ?? { clipArrived: () => {}, printArrived: () => {} };
    const { record, tunnel, openPlan } = this.platform;
    this.openPlan = openPlan;
    if (tunnel) this.tunnel = new TunnelClient(tunnel, () => this.set({ tunnel: this.tunnel?.state ?? null }));
    this.offered = FEATURES.filter((f) => (f !== 'record' || record) && (f !== 'tunnel' || tunnel) && (f !== 'lan' || this.platform.saveLan));
    this.input = new InputSender({
      send: (m) => this.conn?.sendInput(m) ?? false,
      congested: () => this.conn?.inputCongested ?? false,
    });
    this.input.enabled = false;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  state = (): SessionState => this.current;

  // ------------------------------------------------------------------ login

  connect(hostId: string, password?: string): void {
    this.begin(hostId);
    this.credential = password ? { method: 'password', password } : this.pickToken();
    this.open();
  }

  private begin(hostId: string): void {
    // Transfers wait for the same computer, and for no other.
    const again = this.current.hostId === hostId;
    this.leave();
    this.trustWanted = false;
    this.wantedDisplay = null;
    this.wantedQuality = null;
    if (!again) this.files.reset();
    this.current = { ...initial(this.files.state), hostId, toasts: this.current.toasts, tunnel: this.tunnel?.state ?? null };
    this.set({ phase: 'connecting', hostName: this.known?.alias || this.known?.name || '' });
    this.usedToken = null;
  }

  private get known() {
    return this.storage.hosts().find((h) => h.id === this.current.hostId);
  }

  /** The computer that the server did not let this device through to. */
  get shutOut(): { hostId: string; password?: string } | null {
    const { hostId, error } = this.current;
    if (error !== 'signal:server-key') return null;
    return { hostId, ...(this.credential?.method === 'password' ? { password: this.credential.password } : {}) };
  }

  /** After a failure: the same computer again, with the credential if it was never used. */
  retry(): void {
    const { hostId } = this.current;
    const password = this.credential?.method === 'password' ? this.credential.password : undefined;
    this.connect(hostId, password);
  }

  submitPassword(password: string, trust: boolean): void {
    this.trustWanted = trust;
    this.login({ method: 'password', password });
  }

  submitCode(code: string): void {
    if (!this.conn?.readyForCode) return this.showForm('auth:timeout');
    this.set({ phase: 'verifying', error: null });
    this.conn.submitCode(code);
  }

  requestAccept(): void {
    this.trustWanted = false;
    this.login({ method: 'prompt' });
  }

  private login(cred: Credential): void {
    this.usedToken = null;
    this.set({ error: null });
    if (this.conn?.readyForCredential) this.useCredential(cred);
    else {
      this.credential = cred;
      this.set({ phase: 'connecting' });
      this.open();
    }
  }

  /** Back to the home screen, ending the session for good. */
  disconnect(): void {
    const { hostId } = this.current;
    this.leave();
    if (hostId) this.storage.setToken('resume', hostId, null);
    this.storage.active = null;
    this.files.reset();
    this.current = { ...initial(this.files.state), toasts: this.current.toasts.filter((t) => t.stay), tunnel: this.tunnel?.state ?? null };
    this.set({});
  }

  private leave(): void {
    clearTimeout(this.retryTimer);
    this.wakeSocket?.close();
    this.wakeSocket = null;
    this.credential = null;
    this.input.releaseAll();
    this.dropConnection();
  }

  private dropConnection(intended = true): void {
    void this.stopRecording();
    this.clip.reset();
    this.tunnel?.detach();
    clearInterval(this.pingTimer);
    clearInterval(this.watchTimer);
    clearTimeout(this.probeTimer);
    this.limitTimers.forEach(clearTimeout);
    this.badge = '';
    this.pings.clear();
    const conn = this.conn;
    this.conn = null;
    conn?.close(intended ? 'client-left' : 'error', intended);
    this.input.enabled = false;
    this.input.forget();
    this.files.detach();
  }

  private pickToken(): Credential | null {
    const { hostId } = this.current;
    for (const kind of ['resume', 'trusted'] as const) {
      const t = this.storage.token(kind, hostId);
      if (!t) continue;
      if (t.expiresAt !== null && t.expiresAt < Date.now()) {
        this.storage.setToken(kind, hostId, null);
        continue;
      }
      this.usedToken = kind;
      return { method: 'token', token: t.token };
    }
    this.usedToken = null;
    return null;
  }

  private open(): void {
    this.dropConnection(this.current.phase !== 'reconnecting');
    this.attempts.push(Date.now());
    const conn: HostConnection = new HostConnection(
      { hostId: this.current.hostId, deviceId: this.storage.deviceId, clientName: this.clientName, features: this.offered },
      // One that just failed gets a rest: the way through the server works everywhere.
      Date.now() < this.noDoorUntil ? { ...this.deps, door: () => null } : this.deps,
      {
        challenge: (c) => this.conn === conn && this.onChallenge(c),
        pending: () => this.conn === conn && this.set({ phase: 'pending' }),
        code: (retry) => this.conn === conn && this.set({ phase: 'code', error: retry ? 'wrong-code' : null }),
        authenticated: (method, permissions) => this.conn === conn && this.onAuthenticated(method, permissions),
        authFailed: (reason, retryAfterMs) => this.conn === conn && this.onAuthFailed(reason, retryAfterMs),
        stream: (stream) => this.conn === conn && this.set({ stream }),
        control: (msg) => this.conn === conn && this.onControl(msg),
        fileChannel: (ch) => this.conn === conn && this.files.attach(ch),
        tunnelChannel: (ch) => this.conn === conn && this.tunnel?.attach(ch),
        unstable: (unstable) => this.conn === conn && this.set({ unstable }),
        doorMissed: () => (this.noDoorUntil = Date.now() + DOOR_REST_MS),
        closed: (code) => {
          if (this.conn !== conn) return;
          if (conn.direct && (code === 'webrtc-failed' || code === 'no-response')) this.noDoorUntil = Date.now() + DOOR_REST_MS;
          this.onClosed(code);
        },
      },
    );
    this.conn = conn;
    conn.start();
  }

  private useCredential(cred: Credential): void {
    if (this.current.phase !== 'reconnecting') this.set({ phase: 'verifying' });
    void this.conn?.authenticate(cred);
  }

  private onChallenge(c: Challenge): void {
    this.set({ methods: c.methods, hostName: this.current.hostName || c.hostName });
    const cred = this.credential;
    this.credential = null;
    if (cred) this.useCredential(cred);
    else this.showForm(null);
  }

  private showForm(error: FailureCode | null): void {
    clearTimeout(this.retryTimer);
    this.storage.active = null;
    this.set({ phase: 'auth', error, stream: null, wakeUntil: 0 });
  }

  private onAuthenticated(method: AuthMethod, permissions: Permissions): void {
    const { hostId, hostName } = this.current;
    const verified = method === 'password' || (method === 'token' && this.usedToken !== null && this.storage.token(this.usedToken, hostId)?.verified === true);
    this.set({ verified, permissions, error: null, lockedUntil: 0, ...(this.current.phase === 'reconnecting' ? {} : { phase: 'starting' as const }) });
    this.storage.touchHost(hostId, this.known?.name ?? hostName);
  }

  private onAuthFailed(reason: AuthFailReason, retryAfterMs?: number): void {
    const { hostId, phase } = this.current;
    if (reason === 'wrong-credentials' && this.usedToken) {
      this.storage.setToken(this.usedToken, hostId, null);
      const next = this.pickToken();
      if (next) this.useCredential(next);
      else this.showForm('token-rejected');
      return;
    }
    if (reason === 'wrong-credentials') return this.showForm('auth:wrong-credentials');
    this.dropConnection(false);
    if (reason === 'timeout' && phase === 'reconnecting') return this.scheduleRetry('auth:timeout');
    if (reason === 'locked') this.set({ lockedUntil: Date.now() + (retryAfterMs ?? 60_000) });
    if (reason === 'denied' && retryAfterMs) this.set({ promptBlockedUntil: Date.now() + retryAfterMs });
    this.showForm(`auth:${reason}`);
  }

  private onClosed(code: FailureCode): void {
    const { phase, hostId } = this.current;
    this.dropConnection(false);
    // The host stopped waiting while the password was being typed; submitting opens a new connection.
    if (phase === 'auth') return;
    if (phase === 'code') return this.showForm('auth:timeout');
    if (Date.now() < this.current.wakeUntil && ASLEEP.has(code)) {
      this.set({ phase: 'waking' });
      return this.retryIn(WAKE_EVERY_MS);
    }
    if ((phase === 'connected' || phase === 'reconnecting') && TRANSIENT.has(code)) return this.scheduleRetry(code);
    this.storage.active = null;
    if (phase === 'connected' || phase === 'reconnecting') this.storage.setToken('resume', hostId, null);
    this.set({ phase: 'ended', error: this.current.wakeUntil && ASLEEP.has(code) ? 'wake-failed' : code, stream: null, wakeUntil: 0 });
  }

  // ----------------------------------------------------------------- waking

  get canWake(): boolean {
    return this.known?.wake !== undefined;
  }

  /** Asks for magic packets, here and from its neighbours, and tries to connect until it answers. */
  wake(hostId: string): void {
    this.begin(hostId);
    const wake = this.known?.wake;
    if (!wake) return;
    this.set({ phase: 'waking', wakeUntil: Date.now() + WAKE_MS });
    void this.platform.wakeNearby?.().catch(() => {});
    this.askNeighbours(wake, hostId);
    this.retryIn(WAKE_EVERY_MS);
  }

  private askNeighbours(wake: WakeInfo, hostId: string): void {
    const socket = this.deps.openSocket();
    this.wakeSocket = socket;
    socket.onopen = () => void withPass(this.deps, (pass) => socket.send(JSON.stringify({ t: 'client:wake', v: PROTOCOL_VERSION, hostId, key: wake.key, ...pass })));
    socket.onmessage = (e) => {
      const msg = typeof e.data === 'string' ? parseFromServer(e.data) : null;
      if (msg?.t !== 'client:woken' && msg?.t !== 'error') return;
      socket.close();
      if (msg.t !== 'error' || this.current.phase !== 'waking') return;
      // Packets from this device may still do it.
      if (this.platform.wakeNearby || msg.code === 'rate-limited') return;
      this.leave();
      this.set({ phase: 'ended', error: `signal:${msg.code}`, wakeUntil: 0 });
    };
  }

  // ----------------------------------------------------------- reconnecting

  private scheduleRetry(code: FailureCode): void {
    const now = Date.now();
    if (this.current.phase !== 'reconnecting') {
      this.lostAt = now;
      this.attempt = 0;
      this.set({ phase: 'reconnecting', unstable: false, rttMs: null, handoff: code === 'bye:handoff', people: [], desk: AT_DESKTOP });
    }
    if (now - this.lostAt > RECONNECT_WINDOW_MS) {
      this.storage.active = null;
      this.set({ phase: 'ended', error: 'connection-lost', stream: null });
      return;
    }
    const backoff = BACKOFF_MS[Math.min(this.attempt++, BACKOFF_MS.length - 1)]!;
    this.retryIn(code === 'signal:rate-limited' ? RATE_LIMIT_WAIT_MS : code === 'bye:handoff' ? 0 : backoff);
  }

  private retryIn(ms: number): void {
    clearTimeout(this.retryTimer);
    const now = Date.now();
    this.attempts = this.attempts.filter((t) => now - t < 60_000);
    const waking = this.current.phase === 'waking';
    const oldest = this.attempts.at(waking ? -MAX_WAKE_ATTEMPTS_PER_MINUTE : -MAX_ATTEMPTS_PER_MINUTE);
    const wait = Math.max(ms, oldest === undefined ? 0 : oldest + 60_000 - now);
    this.retryTimer = setTimeout(() => {
      const { phase } = this.current;
      // Hidden pages are frozen on iOS sooner or later; onVisible() carries on.
      if ((phase !== 'reconnecting' && phase !== 'waking') || this.conn || document.visibilityState === 'hidden') return;
      this.credential = this.pickToken();
      if (this.credential || phase === 'waking') this.open();
      else this.showForm('token-rejected');
    }, wait);
  }

  retryNow(): void {
    if (this.current.phase === 'reconnecting' && !this.conn) this.retryIn(0);
  }

  onVisible(): void {
    if (this.current.phase === 'waking' && !this.conn) return this.retryIn(0);
    if (this.current.phase === 'reconnecting') {
      this.attempt = 0;
      this.retryNow();
      return;
    }
    if (this.current.phase !== 'connected' || !this.conn) return;
    void this.showBadge();
    if (!this.conn.alive) return this.onClosed('connection-lost');
    // Timers stood still in the background, so earlier unanswered pings say nothing.
    this.pings.clear();
    clearTimeout(this.probeTimer);
    const probe = this.ping();
    // Only this one counts: the next of the heartbeat may just be on its way.
    this.probeTimer = setTimeout(() => this.pings.has(probe) && this.onClosed('connection-lost'), RESUME_PROBE_MS);
  }

  onHidden(): void {
    this.input.releaseAll();
  }

  private ping(): number {
    const id = this.nextId++;
    if (this.conn?.sendControl({ t: 'ping', id })) this.pings.set(id, performance.now());
    return id;
  }

  private heartbeat(): void {
    if (document.visibilityState === 'hidden') return;
    if (this.pings.size >= 3) this.onClosed('connection-lost');
    else this.ping();
  }

  // --------------------------------------------------------------- messages

  private onControl(msg: ControlFromHost): void {
    switch (msg.t) {
      case 'welcome':
        this.onWelcome(msg);
        break;
      case 'displays':
        this.set({ displays: msg.displays, activeDisplayId: msg.activeDisplayId });
        break;
      case 'permissions': {
        const before = this.current.permissions;
        this.set({ permissions: msg.permissions });
        this.input.enabled = msg.permissions.input;
        if (before.input && !msg.permissions.input) this.input.forget();
        if (!msg.permissions.audio) this.set({ audio: false });
        if (this.recorder && !msg.permissions.record) {
          void this.stopRecording();
          this.toast(t('錄影已停止並存檔'));
        }
        this.applyPermissions();
        break;
      }
      case 'quality':
        this.set({ quality: msg.quality });
        break;
      case 'cursor':
        this.onCursor?.(msg.x, msg.y, msg.inside);
        break;
      case 'clipboard':
        if (!msg.text) break;
        this.clip.dropOffer();
        this.set({ clipboard: { text: msg.text, at: Date.now() } });
        if (this.onClipboard) this.onClipboard(msg.text);
        else this.toast(t('電腦剪貼簿有新內容'), { copy: msg.text });
        break;
      case 'chat':
        this.addChat(false, msg.text, msg.at);
        if (!this.chatOpen) this.toast(`${this.current.hostName}：${msg.text.slice(0, 80)}`);
        break;
      case 'token':
        this.onToken(msg);
        break;
      case 'pong': {
        const sent = this.pings.get(msg.id);
        if (sent === undefined) break;
        this.pings.clear();
        this.set({ rttMs: performance.now() - sent });
        break;
      }
      case 'notice':
        if (msg.code === 'permission-denied' && Date.now() - this.trustAskedAt < TRUST_REPLY_MS) {
          this.trustAskedAt = 0;
          this.toast(t('無法信任這台裝置（PD-701）'));
        } else if (msg.code === 'permission-denied') {
          // detail is either a permission key or a sentence meant for the user.
          const known = !msg.detail || (PERMISSION_KEYS as readonly string[]).includes(msg.detail);
          this.toast(known ? t('沒有這項權限（PD-702）') : msg.detail!);
        } else this.toast(msg.detail || t('無法完成（PD-703）'));
        break;
      case 'people':
        this.onPeople(msg.you, msg.people);
        break;
      case 'desk':
        this.set({ desk: { where: msg.where, service: msg.service } });
        break;
      case 'privacy':
        this.set({ privacy: msg.on });
        break;
      case 'offer':
        this.clip.onOffer(msg.offer);
        break;
      case 'offer-gone':
        this.clip.onGone(msg.id);
        break;
      case 'clip-done':
        this.clip.onDone(msg.id, msg.ok);
        break;
      case 'wake':
        this.storage.updateHost(this.current.hostId, { wake: msg.wake });
        break;
      case 'lan':
        this.platform.saveLan?.(msg.lan);
        break;
      case 'presence':
        this.storage.updateHost(this.current.hostId, { presence: msg.key });
        break;
      case 'limit':
        this.onLimit(msg.leftMs);
        break;
      case 'wallpaper':
        this.storage.setCover(this.current.hostId, msg.image);
        break;
      case 'bye':
        break;
    }
  }

  private onLimit(leftMs: number | null): void {
    this.limitTimers.forEach(clearTimeout);
    const endsAt = leftMs === null ? null : Date.now() + leftMs;
    this.set({ endsAt });
    this.limitTimers = endsAt === null ? [] : NOTICES_MS.filter((ms) => ms < leftMs!).map((ms) => setTimeout(() => this.noteLimit(endsAt), leftMs! - ms));
    if (endsAt === null) this.dismissKey('limit');
  }

  private noteLimit(endsAt: number): void {
    const { openPlan } = this;
    // Timers of a page in the background come late.
    const n = Math.ceil((endsAt - Date.now()) / 60_000);
    if (n > 0) this.toast(t('連線在 {n} 分鐘後結束', { n }), { key: 'limit', ...(openPlan ? { actions: [{ label: t('輸入授權碼'), run: openPlan }] } : {}) });
  }

  /** Also when it may have been renewed: a better plan lifts the limit of the running connection. */
  async showBadge(): Promise<void> {
    const { conn } = this;
    if (!conn || this.current.phase !== 'connected' || !this.can('limit')) return;
    const badge = await this.platform.badge?.().catch(() => null);
    if (badge && badge !== this.badge && conn === this.conn && conn.sendControl({ t: 'badge', badge })) this.badge = badge;
  }

  private onPeople(you: string, people: Person[]): void {
    const before = this.current.people;
    this.set({ you, people });
    // Who was here first needs no announcement.
    if (!before.length) return;
    for (const p of people) if (p.id !== you && !before.some((b) => b.id === p.id)) this.toast(t('{name} 也連上了這台電腦', { name: p.name }));
    for (const p of people) if (p.id !== you && p.recording && before.some((b) => b.id === p.id && !b.recording)) this.toast(t('{name} 開始錄影', { name: p.name }));
  }

  private applyPermissions(): void {
    const { permissions } = this.current;
    this.files.permitted = permissions.files;
    this.tunnel?.allow(this.can('tunnel', 'tunnel'));
  }

  /** Both sides have the feature, and the PC lets this device use it. */
  can(feature: Feature, permission?: PermissionKey): boolean {
    return this.current.features.has(feature) && (permission === undefined || this.current.permissions[permission]);
  }

  private onWelcome(msg: Extract<ControlFromHost, { t: 'welcome' }>): void {
    const { hostId, audio, privacy } = this.current;
    this.conn?.markEstablished();
    this.attempt = 0;
    this.storage.active = hostId;
    this.storage.touchHost(hostId, msg.hostName);
    const alias = this.known?.alias;
    const theirs = new Set(msg.features);
    this.input.enabled = msg.permissions.input;
    this.set({
      phase: 'connected', hostName: alias || msg.hostName, permissions: msg.permissions, displays: msg.displays,
      activeDisplayId: msg.activeDisplayId, quality: msg.quality, unstable: false, error: null, audio: audio && msg.permissions.audio,
      features: new Set(this.offered.filter((f) => theirs.has(f))), desk: AT_DESKTOP, privacy: false, handoff: false, wakeUntil: 0, endsAt: null,
    });
    this.applyPermissions();
    void this.showBadge();
    this.files.resume({ resume: this.can('resume') });
    if (privacy) this.toast(t('黑屏已解除'));
    // A new connection starts from the host's defaults; bring back what was chosen before the drop.
    if (this.current.audio) this.conn?.sendControl({ t: 'set-audio', enabled: true });
    const quality = this.wantedQuality ?? (this.can('auto') ? 'auto' : msg.quality);
    if (quality !== msg.quality && (quality !== 'auto' || this.can('auto'))) this.conn?.sendControl({ t: 'set-quality', quality }) && this.set({ quality });
    if (this.wantedDisplay && this.wantedDisplay !== msg.activeDisplayId && msg.displays.some((d) => d.id === this.wantedDisplay)) {
      this.setDisplay(this.wantedDisplay);
    }
    if (this.trustWanted) {
      this.trustAskedAt = Date.now();
      this.conn?.sendControl({ t: 'trust' });
    }
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => this.heartbeat(), PING_MS);
    this.ping();
    clearInterval(this.watchTimer);
    const slow = new SlowWatch();
    if (this.can('auto')) this.watchTimer = setInterval(() => void this.watch(slow), WATCH_MS);
  }

  private async watch(slow: SlowWatch): Promise<void> {
    if (document.visibilityState === 'hidden') return;
    const conn = this.conn;
    const fps = slow.add(await this.readStats());
    if (fps !== null && conn === this.conn) conn?.sendControl({ t: 'behind', fps });
  }

  private onToken(msg: Extract<ControlFromHost, { t: 'token' }>): void {
    const { hostId, verified } = this.current;
    // Nothing is stored for good unless the user asked for it.
    const keep = msg.persistent && this.trustWanted;
    this.storage.setToken(keep ? 'trusted' : 'resume', hostId, { token: msg.token, expiresAt: msg.expiresAt, verified });
    if (keep) {
      this.trustWanted = false;
      this.trustAskedAt = 0;
      this.toast(t('已信任此裝置'));
    }
  }

  // ---------------------------------------------------------------- actions

  setDisplay(id: string): void {
    this.wantedDisplay = id;
    this.conn?.sendControl({ t: 'set-display', id });
  }
  setQuality(quality: QualityPreset): void {
    this.wantedQuality = quality;
    if (this.conn?.sendControl({ t: 'set-quality', quality })) this.set({ quality });
  }
  setAudio(enabled: boolean): void {
    if (this.conn?.sendControl({ t: 'set-audio', enabled })) this.set({ audio: enabled });
  }
  sendClipboard(text: string): boolean {
    return this.conn?.sendControl({ t: 'clipboard', text: text.slice(0, MAX_CLIPBOARD_CHARS) }) ?? false;
  }
  sendChat(text: string): boolean {
    const body = text.trim().slice(0, MAX_CHAT_CHARS);
    const at = Date.now();
    if (!body || !this.conn?.sendControl({ t: 'chat', text: body, at })) return false;
    this.addChat(true, body, at);
    return true;
  }
  setChatOpen(open: boolean): void {
    this.chatOpen = open;
    if (open && this.current.unread) this.set({ unread: 0 });
  }
  system(action: SystemAction): void {
    this.conn?.sendControl({ t: 'system', action });
  }
  /** A key of the phone on the other side. */
  nav(key: NavKey): void {
    this.conn?.sendControl({ t: 'nav', key });
  }
  /** The PC answers with `privacy` when its screen really is black. */
  setPrivacy(on: boolean): void {
    this.conn?.sendControl({ t: 'privacy', on });
  }
  draw(msg: DrawMessage): void {
    this.conn?.sendControl(msg);
  }

  /** Must run inside a user gesture, or there is no sound in it. */
  startRecording(): void {
    const { stream, displays, activeDisplayId, permissions } = this.current;
    const { record } = this.platform;
    if (!record || this.recorder || !stream || !this.can('record', 'record')) return;
    const { width, height } = displays.find((d) => d.id === activeDisplayId) ?? { width: 1920, height: 1080 };
    // Everyone is told before the first picture is kept.
    this.conn?.sendControl({ t: 'recording', on: true });
    const run = (this.recorder = record({
      stream, width, height, sound: permissions.audio,
      failed: () => {
        this.toast(t('錄影中斷，已存檔'));
        void this.stopRecording();
      },
    }));
    run.then(
      () => this.recorder === run && this.set({ recording: { since: Date.now() } }),
      () => {
        if (this.recorder !== run) return;
        this.recorder = null;
        this.conn?.sendControl({ t: 'recording', on: false });
        this.toast(t('這台裝置無法錄影'));
      },
    );
  }

  async stopRecording(): Promise<void> {
    const run = this.recorder;
    if (!run) return;
    this.recorder = null;
    this.set({ recording: null });
    this.conn?.sendControl({ t: 'recording', on: false });
    await run.then((r) => r.stop()).catch(() => this.toast(t('錄影存檔失敗')));
  }
  async readStats(): Promise<LinkStats | null> {
    const pc = this.conn?.peer;
    try {
      return pc ? await this.stats.read(pc) : null;
    } catch {
      return null;
    }
  }

  toast(text: string, o: Omit<Toast, 'id' | 'text'> = {}): void {
    const id = this.nextId++;
    const others = this.current.toasts.filter((t) => !o.key || t.key !== o.key);
    const passing = others.filter((t) => !t.stay).at(-1);
    this.set({ toasts: [...others.filter((t) => t.stay).slice(-MAX_WAITING_TOASTS), ...(passing ? [passing] : []), { id, text, ...o }] });
    if (!o.stay) setTimeout(() => this.dismissToast(id), o.copy || o.actions ? 6000 : 4000);
  }
  dismissKey(key: string): void {
    const t = this.current.toasts.find((x) => x.key === key);
    if (t) this.dismissToast(t.id);
  }
  dismissToast(id: number): void {
    if (this.current.toasts.some((t) => t.id === id)) this.set({ toasts: this.current.toasts.filter((t) => t.id !== id) });
  }

  private addChat(mine: boolean, text: string, at: number): void {
    const item: ChatItem = { id: this.nextId++, mine, text, at };
    this.set({ chat: [...this.current.chat.slice(-499), item], unread: mine || this.chatOpen ? 0 : this.current.unread + 1 });
  }

  private set(patch: Partial<SessionState>): void {
    this.current = { ...this.current, ...patch };
    for (const fn of this.listeners) fn();
  }
}
