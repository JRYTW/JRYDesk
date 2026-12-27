import {
  MAX_CHAT_CHARS, parseControlFromClient, parseFileFromClient, parseInput,
  type ControlFromClient, type ControlFromHost, type DeskPlace, type DisplayInfo, type FileFromHost, type Offer,
  type FileFromClient, type Feature, type PermissionKey, type Person, type QualityPreset, type LanInfo, type SystemAction, type WakeInfo,
} from '@jrydesk/protocol';
import { t } from '@jrydesk/i18n';
import type { ChannelName } from '../shared/ipc.ts';
import type { HostAuth } from './auth.ts';
import { ClipboardSync, type ClipboardHub } from './clipboard-sync.ts';
import { FileService, type FileDeps } from './files.ts';
import { toNormalized, type Point, type Rect } from './input/coords.ts';
import type { InputController, InputDevice } from './input/controller.ts';
import type { Peer } from './session-manager.ts';
import { TunnelService } from './tunnel.ts';

export interface DisplaySource {
  list(): DisplayInfo[];
  bounds(id: string): Rect | null;
}

export type Drawing = Extract<ControlFromClient, { t: 'draw' | 'draw-undo' | 'draw-clear' }>;

export interface LiveDeps {
  auth: HostAuth;
  hostName: string;
  /** What the host can do; the client decides which of it is used. */
  features: readonly Feature[];
  displays: DisplaySource;
  input: InputDevice;
  cursor(): Point | null;
  wake(): WakeInfo | null;
  lan(): LanInfo | null;
  /** With this key a client may ask the server whether this computer is online; null where that is not known. */
  presence(): string | null;
  /** Milliseconds until this connection ends; null: whenever people like. */
  limit(): number | null;
  /** The client shows its plan. */
  badge(badge: string): void;
  wallpaper(): Promise<string>;
  clipboard: ClipboardHub;
  files: Pick<FileDeps, 'roots' | 'uploadDir' | 'store'>;
  /** Resolves when the RTC window has handed the data to the channel. */
  send(channel: ChannelName, data: string | Uint8Array): Promise<void>;
  video: { quality(q: QualityPreset): void; behind(fps: number): void; display(id: string): void; audio(on: boolean): void };
  system(action: SystemAction): Promise<boolean>;
  chat(text: string, at: number): void;
  draw(m: Drawing): void;
  /** The client moved the cursor. */
  moved(): void;
  privacy: { on(): boolean; set(on: boolean): void };
  /** What the PC shows. `service`: it can be seen and used from here even when that is not the desktop. */
  place(): { where: DeskPlace; service: boolean };
  /** The sign-in host only has a copy of the trusted devices. */
  trusts: boolean;
  bye(): void;
  changed(): void;
}

/** So soon after a push the cursor is where it is because of it. */
const FOLLOW_MS = 400;
const WALLPAPER_MS = 4000;
const CURSOR_MS = 33;
const NOTICE_MS = 3000;
/** Every message is shown by Windows and goes on to everyone else, and nobody types faster than this. */
const CHAT = { messages: 20, ms: 10_000 };
/** JSON escapes can triple a text; a longer message would make the data channel throw. */
const MAX_MESSAGE_BYTES = 250_000;

/** Everything one client can do once it is in. Every message is checked against `peer.permissions`. */
export class LiveSession {
  quality: QualityPreset;
  displayId: string;
  private readonly input: InputController;
  private lastPeople = '';
  private lastWake = '';
  private lastLan = '';
  private lastPrivacy = false;
  private lastPlace = JSON.stringify({ where: 'user', service: false });
  private wantsAudio = false;
  private ready = false;
  private ended = false;
  private readonly files: FileService;
  private readonly clipboard: ClipboardSync;
  private readonly tunnel: TunnelService;
  /** Where the client puts what is meant for the clipboard. One at a time. */
  private clip: { id: string; dir: Promise<string> } | null = null;
  /** Printed documents that this client may fetch, by the id of their offer. */
  private readonly prints = new Map<string, string>();
  private cursorTimer: NodeJS.Timeout | null = null;
  private lastCursor = '';
  /** When this client last moved the cursor like a mouse does, without knowing where it is. */
  private pushedAt = -Infinity;
  private readonly notices = new Map<string, number>();
  /** When the latest messages came. */
  private chats: number[] = [];

  constructor(readonly peer: Peer, private readonly d: LiveDeps) {
    const all = d.displays.list();
    this.displayId = (all.find((x) => x.primary) ?? all[0])?.id ?? '';
    this.quality = this.has('auto') ? 'auto' : 'balanced';
    this.input = d.input.controller(() => this.activeBounds);
    this.files = new FileService({
      ...d.files, deviceId: peer.deviceId, resume: this.has('resume'),
      send: (data) => (this.ended ? Promise.resolve() : d.send('file', data)),
      clipFolder: (id) => this.clipFolder(id),
      offered: (id, index) => (index === 0 && this.prints.get(id)) || this.clipboard.offer(id, index),
    });
    this.clipboard = new ClipboardSync(d.clipboard, {
      text: (text) => this.say({ t: 'clipboard', text }),
      offer: (offer) => this.say({ t: 'offer', offer }),
      gone: (id) => this.say({ t: 'offer-gone', id }),
      tooMany: () => this.notice('action-failed', t('複製的項目太多（PD-706）')),
    }, this.has('clip'));
    this.tunnel = new TunnelService({
      send: (data) => (this.ended ? Promise.resolve() : d.send('tunnel', data)),
      allowed: () => this.has('tunnel') && peer.permissions.tunnel,
      used: (on) => {
        peer.tunneling = on;
        d.changed();
      },
    });
  }

  /** Both sides have it. */
  has(f: Feature): boolean {
    return this.peer.features.includes(f) && this.d.features.includes(f);
  }

  get activeBounds(): Rect | null {
    return this.d.displays.bounds(this.displayId);
  }

  say(m: ControlFromHost): void {
    const s = JSON.stringify(m);
    if (this.ready && !this.ended && Buffer.byteLength(s) <= MAX_MESSAGE_BYTES) void this.d.send('control', s);
  }

  /** Also called when the network changes. */
  sayWake(): void {
    const wake = this.ready && this.has('wake') ? this.d.wake() : null;
    const key = JSON.stringify(wake);
    if (!wake || key === this.lastWake) return;
    this.lastWake = key;
    this.say({ t: 'wake', wake });
  }

  /** Also called when the network changes. */
  sayLan(): void {
    const lan = this.ready && this.has('lan') ? this.d.lan() : null;
    const key = JSON.stringify(lan);
    if (!lan || key === this.lastLan) return;
    this.lastLan = key;
    this.say({ t: 'lan', lan });
  }

  /** A client takes the desktop for granted until it hears otherwise. */
  sayPlace(): void {
    const place = this.d.place();
    const key = JSON.stringify(place);
    if (!this.ready || !this.has('desk') || key === this.lastPlace) return;
    this.lastPlace = key;
    this.say({ t: 'desk', ...place });
  }

  /** At the start and after each change. */
  sayLimit(): void {
    if (this.has('limit')) this.say({ t: 'limit', leftMs: this.d.limit() });
  }

  private sayPresence(): void {
    const key = this.has('presence') ? this.d.presence() : null;
    if (key) this.say({ t: 'presence', key });
  }

  sayPrivacy(): void {
    const on = this.d.privacy.on();
    if (!this.ready || !this.has('privacy') || on === this.lastPrivacy) return;
    this.lastPrivacy = on;
    this.say({ t: 'privacy', on });
  }

  /** Something that this client asked for did not work. */
  sayFailed(why: string): void {
    this.notice('action-failed', why);
  }

  // ------------------------------------------------------------ channels

  channel(name: ChannelName, open: boolean): void {
    if (!open) {
      if (name === 'input') this.input.releaseAll();
      return;
    }
    if (name !== 'control' || this.ready) return;
    this.ready = true;
    const { peer } = this;
    this.say({
      t: 'welcome', hostName: this.d.hostName, permissions: { ...peer.permissions },
      displays: this.d.displays.list(), activeDisplayId: this.displayId, quality: this.quality, features: [...this.d.features],
    });
    // expiresAt null: the ten minutes only start when the session drops, which nobody can date yet.
    this.say({ t: 'token', token: this.d.auth.issueResume(peer.deviceId, peer.origin, peer.epoch), expiresAt: null, persistent: false });
    this.sayLimit();
    this.sayWake();
    this.sayPresence();
    this.sayLan();
    this.sayPlace();
    this.sayPrivacy();
    if (peer.permissions.clipboard) this.clipboard.start();
    // The first seconds belong to the picture.
    if (this.has('wallpaper')) setTimeout(() => void this.d.wallpaper().then((image) => this.say({ t: 'wallpaper', image }), () => {}), WALLPAPER_MS).unref();
    this.cursorTimer = setInterval(() => this.reportCursor(), CURSOR_MS);
  }

  frame(channel: ChannelName, data: string | ArrayBuffer): void {
    if (this.ended) return;
    if (channel === 'file') return this.onFile(data);
    if (channel === 'tunnel') return typeof data === 'string' ? undefined : this.tunnel.frame(data);
    if (typeof data !== 'string') return;
    if (channel === 'input') this.onInput(data);
    else this.onControl(data);
  }

  private allowed(key: PermissionKey): boolean {
    if (this.peer.permissions[key]) return true;
    this.notice('permission-denied', key);
    return false;
  }

  private notice(code: 'permission-denied' | 'action-failed', detail: string): void {
    const at = this.notices.get(detail) ?? 0;
    if (Date.now() - at < NOTICE_MS) return;
    this.notices.set(detail, Date.now());
    this.say({ t: 'notice', code, detail });
  }

  private onInput(data: string): void {
    const m = parseInput(data);
    if (!m) return;
    // Letting go is always fine, and everything was released when the permission went away.
    if (m.t === 'release') return this.input.releaseAll();
    if (!this.allowed('input')) return;
    const r = this.input.handle(m);
    if (m.t === 'rel') this.pushedAt = Date.now();
    if (m.t === 'rel' || m.t === 'move') this.d.moved();
    if (r === 'refused') this.notice('action-failed', t('目前畫面不接受輸入（PD-704）'));
    else if (r === 'own-window') this.notice('permission-denied', t('JRYDesk 視窗不能遠端操作（PD-705）'));
  }

  private chat(text: string): void {
    const now = Date.now();
    this.chats = this.chats.filter((at) => now - at < CHAT.ms);
    if (this.chats.length >= CHAT.messages) return this.notice('action-failed', t('訊息傳得太快（PD-707）'));
    this.chats.push(now);
    this.d.chat(text, now);
  }

  private onControl(data: string): void {
    const m = parseControlFromClient(data);
    if (m) this.control(m);
  }

  private control(m: ControlFromClient): void {
    switch (m.t) {
      case 'set-display': return this.switchDisplay(m.id);
      case 'set-quality':
        this.quality = m.quality;
        this.d.video.quality(m.quality);
        this.say({ t: 'quality', quality: m.quality });
        return;
      case 'behind':
        if (this.has('auto')) this.d.video.behind(m.fps);
        return;
      case 'set-audio':
        this.wantsAudio = m.enabled;
        if (m.enabled) this.allowed('audio');
        return this.applyAudio();
      case 'clipboard':
        if (this.allowed('clipboard')) void this.clipboard.receive(m.text);
        return;
      case 'clip-set':
        if (this.has('clip')) void this.clipSet(m.id, m.kind);
        return;
      case 'chat': return this.chat(m.text);
      case 'system':
        // Ctrl+Alt+Del is nothing but keys.
        if (this.allowed(m.action === 'sas' ? 'input' : 'system')) {
          void this.d.system(m.action).then((ok) => ok || this.notice('action-failed', t('無法執行（PD-708）')));
        }
        return;
      case 'recording':
        if (m.on && !this.allowed('record')) return;
        this.peer.recording = m.on;
        return this.d.changed();
      case 'draw':
      case 'draw-undo':
      case 'draw-clear':
        if (this.has('draw') && this.allowed('draw')) this.d.draw(m);
        return;
      case 'privacy':
        if (this.has('privacy') && this.allowed('privacy')) this.d.privacy.set(m.on);
        return;
      case 'badge': return this.has('limit') ? this.d.badge(m.badge) : undefined;
      case 'trust': return this.d.trusts ? this.trust() : undefined;
      case 'ping': return this.say({ t: 'pong', id: m.id });
      case 'bye': return this.d.bye();
    }
  }

  private onFile(data: string | ArrayBuffer): void {
    // Only for uploads that were allowed, and are cut when the permission goes away.
    if (typeof data !== 'string') return this.files.chunk(data);
    const m = parseFileFromClient(data);
    if (!m) return;
    const need = this.needs(m);
    if (need === 'nothing' || (need && this.allowed(need))) return void this.files.handle(m, need === 'nothing' ? undefined : need).catch(() => {});
    let reply: FileFromHost | null = null;
    if ('req' in m) reply = { t: 'list-error', req: m.req, code: 'denied' };
    else if (m.t === 'download' || m.t === 'upload') reply = { t: 'file-error', id: m.id, code: 'denied' };
    if (reply) void this.d.send('file', JSON.stringify(reply));
  }

  /** null: the other side never agreed on it. */
  private needs(m: FileFromClient): PermissionKey | 'nothing' | null {
    if (m.t === 'upload-end' || m.t === 'file-cancel') return 'nothing';
    if (m.t === 'download' && m.offer) return this.prints.has(m.offer.id) ? 'print' : this.has('clip') ? 'clipboard' : null;
    if ((m.t === 'upload' || m.t === 'mkdir') && m.clip !== undefined) return this.has('clip') ? 'clipboard' : null;
    const folders = m.t === 'tree' || m.t === 'mkdir' || (m.t === 'upload' && (m.rel ?? m.batch) !== undefined);
    return folders && !this.has('tree') ? null : 'files';
  }

  private clipFolder(id: string): Promise<string> {
    if (this.clip?.id !== id) {
      this.dropClip();
      this.clip = { id, dir: this.d.clipboard.folders.make() };
    }
    return this.clip.dir;
  }

  private dropClip(): void {
    const { clip } = this;
    this.clip = null;
    if (clip) void clip.dir.then((dir) => this.d.clipboard.folders.remove(dir), () => {});
  }

  private async clipSet(id: string, kind: 'image' | 'files'): Promise<void> {
    const { clip } = this;
    let ok = false;
    if (this.allowed('clipboard') && clip?.id === id) {
      this.clip = null;
      ok = await clip.dir.then((dir) => this.clipboard.receiveFiles(dir, kind), () => false);
    }
    this.say({ t: 'clip-done', id, ok });
  }

  /** A document was printed for whoever is connected. False: not for this client. */
  offerPrint(offer: Offer, file: string): boolean {
    if (!this.ready || this.ended || !this.has('print') || !this.peer.permissions.print) return false;
    this.prints.set(offer.id, file);
    this.say({ t: 'offer', offer });
    return true;
  }

  /** Its file is about to be deleted. */
  printGone(id: string): void {
    if (this.prints.delete(id)) this.say({ t: 'offer-gone', id });
  }

  private trust(): void {
    const token = this.d.auth.trust(this.peer.deviceId, this.peer.name, this.peer.origin, this.peer.epoch);
    if (token) this.say({ t: 'token', token, expiresAt: null, persistent: true });
    else this.notice('permission-denied', t('無法信任這台裝置（PD-701）'));
    this.d.changed();
  }

  // ------------------------------------------------------- host controls

  setPermission(key: PermissionKey, on: boolean): void {
    const { peer } = this;
    if (peer.permissions[key] === on) return;
    peer.permissions[key] = on;
    if (!on && key === 'input') this.input.releaseAll();
    if (!on && key === 'record') peer.recording = false;
    if (!on) void this.files.abortAll('denied', key);
    if (!on && key === 'tunnel') this.tunnel.closeAll('denied');
    if (key === 'clipboard' && this.ready) on ? this.clipboard.start() : this.clipboard.stop();
    if (!on && key === 'clipboard') this.dropClip();
    if (key === 'audio') this.applyAudio();
    this.say({ t: 'permissions', permissions: { ...peer.permissions } });
    this.d.changed();
  }

  sendChat(text: string, at: number): void {
    this.say({ t: 'chat', text: text.slice(0, MAX_CHAT_CHARS), at });
  }

  sayPeople(people: Person[]): void {
    const key = JSON.stringify(people);
    if (!this.ready || !this.has('people') || key === this.lastPeople) return;
    this.lastPeople = key;
    this.say({ t: 'people', you: this.peer.id, people });
  }

  private applyAudio(): void {
    this.d.video.audio(this.wantsAudio && this.peer.permissions.audio);
  }

  // ------------------------------------------------------------ displays

  private switchDisplay(id: string): void {
    if (id !== this.displayId && this.d.displays.bounds(id)) {
      this.input.releaseAll();
      this.show(id);
    } else this.sayDisplays();
  }

  private sayDisplays(): void {
    this.say({ t: 'displays', displays: this.d.displays.list(), activeDisplayId: this.displayId });
  }

  /** Monitors were plugged, unplugged or resized. */
  displaysChanged(): void {
    const all = this.d.displays.list();
    if (!all.some((x) => x.id === this.displayId)) {
      this.displayId = (all.find((x) => x.primary) ?? all[0])?.id ?? this.displayId;
    }
    this.lastCursor = '';
    this.d.video.display(this.displayId);
    this.sayDisplays();
  }

  recapture(): void {
    this.d.video.display(this.displayId);
  }

  private reportCursor(): void {
    const p = this.d.cursor();
    const b = this.activeBounds;
    if (!p || !b) return;
    const n = toNormalized(p, b);
    if (!n.inside && Date.now() - this.pushedAt < FOLLOW_MS && this.follow(p)) return;
    const key = `${n.x},${n.y},${n.inside}`;
    if (key === this.lastCursor) return;
    this.lastCursor = key;
    this.say({ t: 'cursor', ...n });
  }

  /** Pushed over the edge of the display: shows the one where the cursor went, with whatever is being dragged. */
  private follow(p: Point): boolean {
    const next = this.d.displays.list().find(({ id }) => {
      const b = this.d.displays.bounds(id);
      return b !== null && toNormalized(p, b).inside;
    });
    if (!next || next.id === this.displayId) return false;
    this.show(next.id);
    return true;
  }

  private show(id: string): void {
    this.displayId = id;
    this.lastCursor = '';
    this.d.video.display(id);
    this.sayDisplays();
  }

  /** The link is shaky; a held button must not keep dragging meanwhile. */
  pause(): void {
    this.input.releaseAll();
  }

  end(bye?: Extract<ControlFromHost, { t: 'bye' }>['reason']): void {
    if (this.ended) return;
    // Clients from before 4.0 do not know that reason.
    if (bye) this.say({ t: 'bye', reason: (bye === 'time-limit' || bye === 'guest-limit') && !this.has('limit') ? 'closed-by-host' : bye });
    this.ended = true;
    if (this.cursorTimer) clearInterval(this.cursorTimer);
    this.clipboard.stop();
    this.input.close();
    this.tunnel.stop();
    void this.files.abortAll().then(() => this.dropClip());
  }
}
