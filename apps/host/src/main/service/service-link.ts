import { EventEmitter } from 'node:events';
import net from 'node:net';
import { openPipe, type OpenPipe } from './pipe-owner.ts';
import {
  encode, HEADER_BYTES, MAX_HANDOFF_BYTES, MAX_INPUT_EVENTS, MAX_JSON_BYTES, MAX_NAME_CHARS, MAX_NAMES, MAX_STORE_BYTES, MessageReader, parseFromService, parsePicture, PIPE_NAME, TYPE_JSON, TYPE_PICTURE,
  type FromService, type Picture, type PowerAction, type PrivacyNews, type ServiceRole, type ServiceState, type StandDownReason, type ToService,
} from './protocol.ts';

/**
 * absent: there is no service, so JRYDesk works on its own as it always did.
 * standby: another host of this computer is in charge; stay offline.
 * active: this host is in charge; be online.
 */
export type LinkMode = 'absent' | 'standby' | 'active';

export interface ServiceLinkEvents {
  mode: [mode: LinkMode];
  /** Null when the service went away. */
  state: [state: ServiceState | null];
  /** Call `done` once the picture has been used; only then the next one of this screen is sent. */
  picture: [picture: Picture, done: () => void];
  /** Physical pixels, while pictures are watched. */
  cursor: [x: number, y: number];
  /** Windows refused input that went through the service. */
  inputFailed: [];
  failed: [what: 'sas' | 'power'];
  /** For PrivacyScreen. */
  privacy: [news: PrivacyNews];
  /**
   * For the sign-in host: the settings, before `mode` becomes active. For the app: the sign-in host has changed them, e.g.
   * used up a recovery code; take that over and call store() again right away, or the older settings win.
   */
  store: [blob: string];
  /** Sessions of the host before this one, to be continued. */
  handoff: [blob: string];
  /** Stop being online. Reply with handoff() first, when there are sessions; the sign-in host then ends itself. */
  standDown: [reason: StandDownReason];
}

export interface ServiceLinkOptions {
  role: ServiceRole;
  version: string;
  /** Tests use a pipe of their own, which does not belong to SYSTEM. */
  pipe?: string;
  open?(name: string): OpenPipe | null;
}

const RETRY_MS = 250;
const MAX_RETRY_MS = 5_000;
/** Without an answer to `hello` for this long, the connection is given up. */
const HELLO_MS = 5_000;
/** A host on standby waits this long for a service that restarts before it goes online by itself. */
const STANDBY_MS = 30_000;
/** Another JRYDesk of the same session took over; the two must not push each other out for ever. */
const REPLACED_MS = 60_000;
const INPUT_BYTES = 40;

/** Quotes and line breaks grow in JSON, so the whole message counts as well. */
const fits = (m: Extract<ToService, { blob: string }>, bytes: number) =>
  Buffer.byteLength(m.blob) <= bytes && encode(m).length <= HEADER_BYTES + MAX_JSON_BYTES;

/** Connection to the system service. Without one it keeps looking quietly, because it can be installed at any time. */
export class ServiceLink extends EventEmitter<ServiceLinkEvents> {
  private readonly options: ServiceLinkOptions;
  private socket: net.Socket | null = null;
  private retry: NodeJS.Timeout | null = null;
  private patience: NodeJS.Timeout | null = null;
  private delay = RETRY_MS;
  private stopped = true;
  private currentMode: LinkMode = 'absent';
  private currentState: ServiceState | null = null;
  private wanted: Extract<ToService, { t: 'watch' }> | null = null;
  /** Grows with each `watch`, so that a late done() cannot ask for a picture of the next one. */
  private watchCount = 0;
  private blob: string | null = null;
  private readonly waiting: (() => void)[] = [];
  private known = false;

  constructor(options: ServiceLinkOptions) {
    super();
    this.options = options;
  }

  get mode(): LinkMode {
    return this.currentMode;
  }

  /** Null without a service. */
  get state(): ServiceState | null {
    return this.currentState;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    for (const t of [this.retry, this.patience]) if (t) clearTimeout(t);
    this.retry = this.patience = null;
    this.socket?.destroy();
    this.socket = null;
    this.settle();
  }

  /** Resolves when it is known whether there is a service and, if so, whether this host is in charge. */
  ready(): Promise<void> {
    return this.known ? Promise.resolve() : new Promise((resolve) => this.waiting.push(resolve));
  }

  /** Remembered over reconnects. Ids are those of `state.screens`; without a list all screens are sent. */
  watch(on: boolean, screens?: number[]): void {
    this.wanted = on ? { t: 'watch', on, ...(screens ? { screens } : {}) } : null;
    this.watchCount++;
    this.send(this.wanted ?? { t: 'watch', on: false });
  }

  /** INPUT structures as packInputs() makes them. False when this host is not in charge of a service. */
  input(events: Buffer): boolean {
    if (this.currentMode !== 'active' || !this.socket || events.length === 0 || events.length % INPUT_BYTES) return false;
    for (let at = 0; at < events.length; at += MAX_INPUT_EVENTS * INPUT_BYTES) {
      this.send({ t: 'input', events: events.subarray(at, at + MAX_INPUT_EVENTS * INPUT_BYTES).toString('base64') });
    }
    return true;
  }

  /** Ctrl+Alt+Del. */
  sas(): boolean {
    return this.currentMode === 'active' && this.send({ t: 'sas' });
  }

  /** For the sign-in host, whose account may not do it itself. */
  power(action: PowerAction): boolean {
    return this.currentMode === 'active' && this.send({ t: 'power', action });
  }

  /**
   * Everything the sign-in host needs to be this computer; '' when it shall not exist. Sent again after each reconnect,
   * so a service that was installed later gets it too.
   */
  store(blob: string): void {
    if (!fits({ t: 'store', blob }, MAX_STORE_BYTES)) throw new RangeError('store too large');
    this.blob = blob;
    this.send({ t: 'store', blob });
  }

  /** For PrivacyScreen. Turns black screens on, or changes their names; without names it turns them off. */
  privacy(id: number, names: readonly string[] | null): boolean {
    if (this.currentMode !== 'active') return false;
    if (!names) return this.send({ t: 'privacy', id, on: false });
    // By characters and not by UTF-16 units: half an emoji would make the service refuse the message.
    const short = names.slice(0, MAX_NAMES).map((n) => Array.from(n, (c) => (/^[\ud800-\udfff]$/.test(c) ? '\ufffd' : c)).slice(0, MAX_NAME_CHARS).join(''));
    return this.send({ t: 'privacy', id, on: true, names: short });
  }

  handoff(blob: string): boolean {
    return blob.length > 0 && fits({ t: 'handoff', blob }, MAX_HANDOFF_BYTES) && this.send({ t: 'handoff', blob });
  }

  private send(m: ToService): boolean {
    return this.socket !== null && this.currentState !== null && (this.socket.write(encode(m)), true);
  }

  private connect(): void {
    this.retry = null;
    const name = this.options.pipe ?? PIPE_NAME;
    let pipe: OpenPipe | null = null;
    try {
      pipe = (this.options.open ?? openPipe)(name);
    } catch {
      // Without the check there is no connection.
    }
    if (!pipe?.ownedBySystem) {
      pipe?.close();
      this.lost();
      return;
    }
    const socket = net.connect(name);
    this.socket = socket;
    const hello = setTimeout(() => socket.destroy(), HELLO_MS);
    const reader = new MessageReader((type, content) => {
      if (this.socket !== socket) return;
      if (type === TYPE_PICTURE) this.picture(parsePicture(content));
      const m = type === TYPE_JSON ? parseFromService(content) : null;
      if (m?.t === 'state') clearTimeout(hello);
      if (m) this.handle(m);
    });
    // Until here the pipe was held open, so this is the same one that was checked.
    const release = () => {
      pipe?.close();
      pipe = null;
    };
    socket.once('connect', () => {
      release();
      socket.write(encode({ t: 'hello', version: this.options.version, role: this.options.role }));
    });
    socket.on('data', (chunk: Buffer) => {
      try {
        reader.push(chunk);
      } catch {
        socket.destroy();
      }
    });
    // 'close' follows.
    socket.on('error', () => undefined);
    socket.once('close', () => {
      clearTimeout(hello);
      release();
      if (this.socket !== socket) return;
      this.socket = null;
      this.lost();
    });
  }

  private lost(): void {
    if (this.stopped) return;
    if (this.currentState) {
      this.currentState = null;
      this.emit('state', null);
    }
    if (this.currentMode === 'active') this.setMode('absent');
    if (this.currentMode === 'standby') this.patience ??= setTimeout(() => this.setMode('absent'), STANDBY_MS);
    this.settle();
    this.retry ??= setTimeout(() => this.connect(), this.delay);
    this.delay = Math.min(this.delay * 2, MAX_RETRY_MS);
  }

  private settle(): void {
    this.known = true;
    for (const done of this.waiting.splice(0)) done();
  }

  private setMode(mode: LinkMode): void {
    if (this.patience) clearTimeout(this.patience);
    this.patience = null;
    if (mode === this.currentMode) return;
    this.currentMode = mode;
    this.emit('mode', mode);
  }

  private handle(m: FromService): void {
    switch (m.t) {
      case 'state': {
        const first = this.currentState === null;
        const { t: _, ...state } = m;
        this.currentState = state;
        this.delay = RETRY_MS;
        if (first) {
          if (this.blob !== null) this.send({ t: 'store', blob: this.blob });
          if (this.wanted) this.watch(true, this.wanted.screens);
          if (this.currentMode !== 'active') this.setMode(state.active ? 'active' : 'standby');
          this.settle();
        }
        this.emit('state', state);
        return;
      }
      case 'takeover':
        this.setMode('active');
        return;
      case 'standdown':
        if (this.currentMode === 'active' || this.options.role === 'prelogin') this.emit('standDown', m.reason);
        this.setMode('standby');
        if (m.reason === 'replaced') this.delay = REPLACED_MS;
        return;
      case 'cursor':
        this.emit('cursor', m.x, m.y);
        return;
      case 'failed':
        this.emit('failed', m.what);
        return;
      case 'privacy': {
        const { t: _, ...news } = m;
        this.emit('privacy', news);
        return;
      }
      case 'inputFailed':
        this.emit('inputFailed');
        return;
      case 'store':
        this.emit('store', m.blob);
        return;
      case 'handoff':
        this.emit('handoff', m.blob);
        return;
    }
  }

  private picture(p: Picture | null): void {
    if (!p || !this.wanted) return;
    const count = this.watchCount;
    let used = false;
    const done = () => {
      if (used || count !== this.watchCount) return;
      used = true;
      this.send({ t: 'next', screen: p.screen });
    };
    if (!this.emit('picture', p, done)) done();
  }
}
